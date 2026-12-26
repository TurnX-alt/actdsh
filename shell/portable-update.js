const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { compareVersions, parseVersion } = require('./scripts/lib/version-line.mjs');

const REPO = 'TurnX-alt/actdsh';
const PREVIOUS = 'actdsh-previous.json';
const ARCHIVE_LIMIT = 2 ** 31;

function selectUpdate(releases, current, includePreview) {
  if (!parseVersion(current)) throw new Error('无法识别当前版本');
  const candidates = [];
  for (const release of releases) {
    if (release.draft !== false || !release.published_at || !release.tag_name?.startsWith('dsh-v')) continue;
    const version = release.tag_name.slice(5);
    const parsed = parseVersion(version);
    if (!parsed || compareVersions(version, current) <= 0) continue;
    const preview = release.prerelease !== false || parsed.pre !== '';
    if (preview && !includePreview) continue;
    candidates.push({ version, preview, release });
  }
  candidates.sort((a, b) => compareVersions(b.version, a.version));
  if (!candidates.length) return null;
  const { version, preview, release } = candidates[0];
  const name = 'actdsh-win-x64-' + version + '.zip';
  const url = 'https://github.com/' + REPO + '/releases/download/dsh-v' + version + '/' + name;
  const asset = release.assets.find((item) => item.name === name);
  if (asset?.state !== 'uploaded' || asset.browser_download_url !== url
    || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > ARCHIVE_LIMIT
    || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) {
    throw new Error(version + ' 的 Windows 发行包或 SHA256 信息不完整');
  }
  return { version, preview, url, size: asset.size, digest: asset.digest.slice(7) };
}

async function download(url) {
  const options = { redirect: 'manual', signal: AbortSignal.timeout(15 * 60_000) };
  let response = await fetch(url, options);
  if (response.status === 302) {
    const target = new URL(response.headers.get('location'));
    if (!['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'].includes(target.origin)
      || target.username || target.password) throw new Error('下载来源不属于 GitHub 发行资产');
    response = await fetch(target, options);
  }
  if (response.status !== 200) throw new Error('下载失败，HTTP ' + response.status);
  return response.body;
}

async function fingerprint(dir) {
  const hash = createHash('sha256');
  for (const name of ['actdsh.exe', 'resources/app.asar']) {
    const file = path.join(dir, name);
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.size === 0) throw new Error('应用文件缺失');
    hash.update(String(stat.size) + '\n');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  }
  return hash.digest('hex');
}

async function rollbackTarget(currentDir) {
  const previous = JSON.parse(await fs.promises.readFile(path.join(currentDir, PREVIOUS), 'utf8'));
  const name = previous.directory;
  if (!name || /[\\/:]|[. ]$/.test(name) || name === path.basename(currentDir)) {
    throw new Error('旧版本目录不合法');
  }
  const directory = path.join(path.dirname(currentDir), name);
  if (!(await fs.promises.lstat(directory)).isDirectory() || await fingerprint(directory) !== previous.digest) {
    throw new Error('旧版本文件发生变化，已取消回滚');
  }
  return path.join(directory, 'actdsh.exe');
}

async function stageUpdate(currentDir, update, stream, progress) {
  if (!parseVersion(update.version)) throw new Error('无法识别目标版本');
  const parent = path.dirname(currentDir);
  const target = path.join(parent, 'actdsh-' + update.version);
  if (fs.existsSync(target)) throw new Error('目标已存在，请保留或移走该目录后再试。\n' + target);
  const work = await fs.promises.mkdtemp(path.join(parent, '.actdsh-'));
  const archive = path.join(work, 'package.zip');
  const next = path.join(work, 'app');
  try {
    let bytes = 0;
    const hash = createHash('sha256');
    await pipeline(stream, async function* (body) {
      for await (const chunk of body) {
        bytes += chunk.length;
        if (bytes > update.size) throw new Error('发行包超过声明大小');
        hash.update(chunk);
        progress?.(bytes / update.size);
        yield chunk;
      }
    }, fs.createWriteStream(archive, { flags: 'wx' }));
    if (bytes !== update.size || hash.digest('hex') !== update.digest) throw new Error('发行包大小或 SHA256 不符');
    progress?.(2);
    const script = readFileSync(path.join(__dirname, 'extract-update.ps1'), 'utf8');
    const powershell = process.platform === 'win32'
      ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : 'pwsh';
    await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 600_000,
      env: { ...process.env, ACTDSH_ARCHIVE: archive, ACTDSH_DESTINATION: next },
    }).catch(() => { throw new Error('无法安全解压发行包，请检查可用磁盘空间和目录权限。'); });
    await fingerprint(next);
    const runtime = path.join(next, 'resources', 'dsh', 'runtime');
    const manifest = JSON.parse(await fs.promises.readFile(
      path.join(runtime, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8',
    ));
    if (manifest.version !== update.version) throw new Error('包内 dsh 版本与发行版本不一致');
    for (const file of ['node/node.exe', 'node_modules/@deepseek-ai/dsh/lib/bin.js', 'node_modules/pnpm/package.json']) {
      if (!(await fs.promises.lstat(path.join(runtime, file))).isFile()) throw new Error('便携包载荷不完整');
    }
    const previous = { directory: path.basename(currentDir), digest: await fingerprint(currentDir) };
    await fs.promises.writeFile(path.join(next, PREVIOUS), JSON.stringify(previous), { flag: 'wx' });
    await fs.promises.rename(next, target);
    return path.join(target, 'actdsh.exe');
  } finally {
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}

function installMenu(win) {
  const { app, Menu, dialog } = require('electron');
  const currentDir = path.dirname(process.execPath);
  const version = app.getVersion();
  let busy = false;
  async function run(action) {
    if (busy) return;
    busy = true;
    win.setProgressBar(2);
    try {
      await action();
    } catch (error) {
      if (!win.isDestroyed()) dialog.showErrorBox('版本切换未完成，当前版本已保留', error.message);
    } finally {
      if (!win.isDestroyed()) win.setProgressBar(-1);
      busy = false;
    }
  }
  async function switchTo(exe, message) {
    const { response } = await dialog.showMessageBox(win, {
      message,
      detail: '请先保存工作。重启后请从以下位置打开应用。原目录和 .dsh 用户数据会保留。\n' + exe,
      buttons: ['重启并切换', '暂不切换'], defaultId: 1, cancelId: 1,
    });
    if (response === 0) {
      app.relaunch({ execPath: exe, args: [] });
      app.quit();
    }
  }
  async function check(includePreview) {
    const response = await fetch('https://api.github.com/repos/' + REPO + '/releases?per_page=100', {
      redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error('无法读取 GitHub 发布记录，HTTP ' + response.status);
    const update = selectUpdate(await response.json(), version, includePreview);
    if (!update) {
      const message = includePreview ? '没有更新的版本' : '没有更新的正式版';
      await dialog.showMessageBox(win, { message, detail: '当前版本 ' + version });
      return;
    }
    const { response: choice } = await dialog.showMessageBox(win, {
      message: '下载 ' + update.version + (update.preview ? ' 预发布版' : ' 正式版') + '？',
      detail: '当前版本 ' + version + '。将从 GitHub 下载 ' + Math.ceil(update.size / 1048576)
        + ' MB，核对 SHA256 后解压到同级目录。旧版可用于回滚。',
      buttons: ['下载并校验', '取消'], defaultId: 1, cancelId: 1,
    });
    if (choice !== 0) return;
    const exe = await stageUpdate(currentDir, update, await download(update.url), (value) => {
      if (!win.isDestroyed()) win.setProgressBar(value);
    });
    if (!win.isDestroyed()) await switchTo(exe, '已准备好 ' + update.version);
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    { label: '版本 ' + version, submenu: [
      { label: '检查正式版更新…', click: () => run(() => check(false)) },
      { label: '检查更新（含预发布版）…', click: () => run(() => check(true)) },
      { label: '回滚到上一版…', enabled: fs.existsSync(path.join(currentDir, PREVIOUS)),
        click: () => run(async () => switchTo(await rollbackTarget(currentDir), '回滚到上一个便携版？')) },
    ] },
  ]));
}

module.exports = { installMenu, selectUpdate, stageUpdate, rollbackTarget };
