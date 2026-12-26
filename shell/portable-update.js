const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const path = require('node:path');
const { on, once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { compareVersions, parseVersion } = require('./scripts/lib/version-line.mjs');
const { findCommunity } = require('./scripts/lib/community.mjs');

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

async function checkForUpdate(channel, current, readPage) {
  if (channel === 'community') {
    if (!parseVersion(current)) throw new Error('无法识别当前版本');
    const recommendation = await findCommunity(readPage);
    if (!recommendation) return { message: '暂无社区稳定版' };
    const version = recommendation.tag.slice(5);
    if (compareVersions(version, current) <= 0) return { message: '没有更新的社区稳定版' };
    const preview = recommendation.prerelease;
    const { url, size, digest } = recommendation.windows;
    return {
      message: '下载社区稳定版 ' + version + (preview ? '（上游预发布版）？' : '（上游正式版）？'),
      update: { version, preview, url, size, digest: digest.slice(7) },
    };
  }
  const update = selectUpdate(await readPage(1), current, channel === 'preview');
  if (!update) return { message: channel === 'preview' ? '没有更新的版本' : '没有更新的正式版' };
  return { message: '下载 ' + update.version + (update.preview ? ' 预发布版' : ' 正式版') + '？', update };
}

function trustedAsset(url) {
  const target = URL.parse(url);
  return target && !target.username && !target.password && [
    'https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com',
  ].includes(target.origin);
}

async function* download({ url, size }, request = require('electron').net.request) {
  let received = 0;
  const deadline = AbortSignal.timeout(60 * 60_000);
  for (let attempt = 0; attempt < 3; attempt++) {
    const req = request({ url, redirect: 'manual', credentials: 'omit' });
    const abort = new AbortController();
    const signal = AbortSignal.any([deadline, abort.signal]);
    const idle = setTimeout(() => abort.abort(), 90_000);
    let rejection;
    let redirected = false;
    if (received) req.setHeader('Range', 'bytes=' + received + '-');
    req.on('redirect', (status, method, location) => {
      if (redirected || status !== 302 || method !== 'GET' || !trustedAsset(location)) {
        rejection = '下载来源不属于 GitHub 发行资产';
        abort.abort();
        return;
      }
      redirected = true;
      req.followRedirect();
    });
    req.on('error', () => abort.abort());
    try {
      const ready = once(req, 'response', { signal });
      req.end();
      const [response] = await ready;
      response.on('aborted', () => abort.abort());
      const range = 'bytes ' + received + '-' + (size - 1) + '/' + size;
      if (received ? response.statusCode !== 206 || String(response.headers['content-range']) !== range
        : response.statusCode !== 200) {
        rejection = '下载响应与所请求的文件范围不一致，HTTP ' + response.statusCode;
        throw new Error(rejection);
      }
      for await (const [chunk] of on(response, 'data', { signal, close: ['end'] })) {
        idle.refresh();
        received += chunk.length;
        yield chunk;
      }
      if (received === size) return;
    } catch {
      if (rejection) throw new Error(rejection);
    } finally {
      clearTimeout(idle);
      req.abort();
    }
    if (deadline.aborted || received >= size || attempt === 2) {
      throw new Error('下载中断，已收到 ' + received + ' / ' + size + ' 字节。请检查网络后重新检查更新。');
    }
    await wait((attempt + 1) * 1000);
  }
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
  const { app, Menu, dialog, net } = require('electron');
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
  async function check(channel) {
    const signal = AbortSignal.timeout(20_000);
    const { message, update } = await checkForUpdate(channel, version, async (page) => {
      const response = await net.fetch('https://api.github.com/repos/' + REPO + '/releases?per_page=100&page=' + page, {
        redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
      });
      if (!response.ok) throw new Error('无法读取 GitHub 发布记录，HTTP ' + response.status);
      return response.json();
    });
    if (!update) {
      await dialog.showMessageBox(win, { message, detail: '当前版本 ' + version, buttons: ['关闭'] });
      return;
    }
    const { response: choice } = await dialog.showMessageBox(win, {
      message,
      detail: '当前版本 ' + version + '。将从 GitHub 下载 ' + Math.ceil(update.size / 1048576)
        + ' MB，核对 SHA256 后解压到同级目录。旧版可用于回滚。',
      buttons: ['下载并校验', '取消'], defaultId: 1, cancelId: 1,
    });
    if (choice !== 0) return;
    const exe = await stageUpdate(currentDir, update, download(update), (value) => {
      if (!win.isDestroyed()) win.setProgressBar(value);
    });
    if (!win.isDestroyed()) await switchTo(exe, '已准备好 ' + update.version);
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    { label: '版本 ' + version, submenu: [
      { label: '检查正式版更新…', click: () => run(() => check('official')) },
      { label: '检查更新（含预发布版）…', click: () => run(() => check('preview')) },
      { label: '回滚到上一版…', enabled: fs.existsSync(path.join(currentDir, PREVIOUS)),
        click: () => run(async () => switchTo(await rollbackTarget(currentDir), '回滚到上一个便携版？')) },
      { label: '检查社区稳定版更新…', click: () => run(() => check('community')) },
    ] },
  ]));
}

module.exports = { checkForUpdate, download, installMenu, selectUpdate, stageUpdate, rollbackTarget };
