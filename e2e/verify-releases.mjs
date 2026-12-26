import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { launchSpec, profilePath } from '../tools/portable-switch.mjs';
import { compareVersions, parseVersion } from '../shell/scripts/lib/version-line.mjs';
import history from './migration/history.json' with { type: 'json' };
import { checkPlugin, preparePlugin } from './migration/plugin.mjs';
import { beforeLaunch, checkSession } from './migration/session.mjs';
import { download, extract, verifyDigest } from '../shell/scripts/prepare-runtime.mjs';

if (process.platform !== 'win32') throw new Error('此验收使用 Windows x64 发行包');
const previous = process.argv[2] ?? '0.2.3-alpha.4';
const current = process.env.ACTDSH_CANDIDATE ?? '0.4.0-alpha.2';
const currentHash = process.env.ACTDSH_CANDIDATE_SHA256 ?? '70a0d33ff612255c39f812c9b412b4cdd8f9e141ed80a8150640e3ff72684c07';
const oldHash = history[previous] ?? process.env.ACTDSH_PREVIOUS_SHA256;
if (!parseVersion(current) || !parseVersion(previous) || compareVersions(previous, current) >= 0 ||
    ![oldHash, currentHash].every(value => /^[a-f0-9]{64}$/.test(value))) throw new Error('缺少可信的升级版本与摘要');
const state = {};
const uiFailures = [];
const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'actdsh-')));
const workspace = join(home, 'project');
const source = join(home, '.dsh');
const launcher = join(import.meta.dirname, '../tools/portable-switch.mjs');
const ready = join(home, 'ready');
const contents = '---\nname: release-check\ndescription: Verify portable data across releases\n---\n';
let initialId;

async function install(version, sha256) {
  const file = 'actdsh-win-x64-' + version + '.zip';
  const archive = join(home, file);
  download('https://github.com/TurnX-alt/actdsh/releases/download/dsh-v' + version + '/' + file, archive);
  await verifyDigest(archive, sha256);
  console.log(file, 'SHA-256', sha256);
  extract(archive, join(home, version));
  rmSync(archive);
}

async function waitForService(child, version, log) {
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', text => { output = (output + text).slice(-12000); });
  }
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline && child.exitCode === null) {
    const url = !existsSync(ready)
      ? /dsh web:\s+(https?:\/\/\S+)/.exec(existsSync(log) ? readFileSync(log, 'utf8') : output)?.[1]
      : readFileSync(ready, 'utf8').trim();
    if (url) {
      const parsed = URL.parse(url);
      if (parsed?.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname) &&
        parsed.port && !parsed.username && !parsed.password) {
        parsed.hostname = '127.0.0.1';
        return parsed.href;
      }
    }
    await wait(500);
  }
  const diagnostics = output + '\n' + (existsSync(log) ? readFileSync(log, 'utf8') : '');
  const phase = output.match(/(?:检查目录|锁定资料|检查进程|准备资料|启动应用) [a-zA-Z0-9 _-]{1,100}/)?.[0];
  if (phase) console.error('换版入口', phase);
  const events = diagnostics.match(/(?:ERR_[A-Z_]+|EACCES|ENOENT|[a-zA-Z]+Error|unknown option|Cannot find (?:module|package)|dsh web:|localhost|127\.0\.0\.1|@deepseek-ai\/[\w-]+|\b[a-z.]+ is not a function|not supported|permission denied|invalid config|already exists|failed to load|unrecognized|missing dependency|资料目录|不支持的特殊文件|目录链|已中止复制|资料中实际目录|换版记录|未正常退出|请先关闭|操作失败|换版进程|新版独立资料|旧版原资料)/gi);
  throw new Error('未收到发行版的本机服务地址 ' + version + ' ' + [...new Set(events)].slice(0, 20).join(' '));
}

async function launch(version, stage) {
  console.log('切换阶段', stage, version);
  const dir = join(home, version);
  const executable = join(dir, 'actdsh.exe');
  const runtime = join(dir, 'resources/dsh/runtime');
  const manifest = join(runtime, 'node_modules/@deepseek-ai/dsh/package.json');
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).version, version);
  const dataDir = stage === 'before' ? source : profilePath(stage, source, previous, current);
  const spec = launchSpec(dir, version, dataDir);
  const profile = join(dirname(dataDir), '.actdsh-electron');
  const log = join(profile, 'dsh.log');
  const identity = join(dataDir, '.anonymous-user-id');
  const skill = join(dataDir, 'skills', 'release-check');
  let pid = 0;
  for (const path of [ready, log]) rmSync(path, { force: true });
  const window = action => execFileSync('pwsh.exe', [
    '-NoProfile', '-NonInteractive', '-File', join(import.meta.dirname, 'windows-menu.ps1'),
    '-Executable', executable, '-Action', action, '-TimeoutSeconds', '90', '-ExpectedPid', String(pid),
  ], { encoding: 'utf8', windowsHide: true, timeout: 110000 });
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|SystemRoot|SystemDrive|WINDIR|COMSPEC|PATHEXT|LANG|ProgramFiles|ProgramFiles\(x86\)|ProgramData|PROCESSOR_ARCHITECTURE|PSModulePath)$/i.test(key))),
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, DSH_HOME: source,
    TEMP: home, TMP: home, ACTDSH_READY_FILE: ready,
  };
  const ctx = { home, dataDir, workspace, runtime, env, version, stage, state };
  await preparePlugin(ctx);
  await beforeLaunch(ctx);
  const command = stage === 'before' ? spec.command : join(home, current, 'resources/dsh/runtime/node/node.exe');
  const args = stage === 'before' ? spec.args : [launcher, stage, join(home, previous), join(home, current)];
  const child = spawn(command, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env });
  try {
    const url = await waitForService(child, version, log);
    if (process.env.GITHUB_ACTIONS === 'true') console.log('::add-mask::' + url);
    if (spec.legacy) {
      console.log('原包直启不兼容，使用归档中自带的 dsh web', version);
    } else {
      const desktop = JSON.parse(window('window'));
      pid = desktop.pid;
      if (stage === 'before') assert.equal(pid, child.pid);
      assert.equal(desktop.version, version);
      console.log(desktop.title, desktop.version, 'PID', pid);
    }
    ctx.url = url;
    await checkPlugin(ctx);
    await checkSession(ctx);
    try {
      execFileSync('cmd.exe', ['/d', '/c', 'npm', 'run', 'released'], {
        cwd: import.meta.dirname, env: {
          ...process.env, ACTDSH_READY_URL: url, ACTDSH_SESSION_TITLE: state.title, ACTDSH_SOURCE_VERSION: version,
          ACTDSH_SESSION_MESSAGE: state.message, ACTDSH_ADDED_MESSAGE: state.added.message, ACTDSH_MIGRATION_STAGE: stage,
        },
        timeout: 150000, windowsHide: true, stdio: 'inherit',
      });
    } catch (error) {
      if (error.status !== 1) throw error;
      console.error(stage, version, '界面验证失败，继续收集后续阶段证据');
      uiFailures.push(stage);
    }
    if (!initialId && version !== '0.1.0-rc.7') {
      if (stage === 'before' && !existsSync(identity)) {
        execFileSync(join(runtime, 'node', 'node.exe'), [
          '--input-type=module', '--eval',
          "import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'; getOrCreateAnonymousUserId();",
        ], { cwd: runtime, env, windowsHide: true, timeout: 10000, stdio: 'ignore' });
      }
      initialId = readFileSync(identity);
      assert.ok(initialId.length);
    }
    if (stage === 'before') {
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, 'SKILL.md'), contents, { flag: 'wx' });
    }
    if (spec.legacy) {
      await stopLegacy(child);
    } else {
      window('close');
      const [code, signal] = await once(child, 'exit', { signal: AbortSignal.timeout(30000) });
      assert.equal(code, 0, '发行包退出异常 ' + (signal ?? code));
      window('closed');
    }
    if (initialId && !spec.legacy) assert.ok(readFileSync(identity).equals(initialId), '用户标识变更');
    if (spec.legacy) assert.ok(!existsSync(identity), '新版用户标识写入了初版资料');
    assert.ok(readFileSync(join(skill, 'SKILL.md'), 'utf8') === contents, '用户技能变更');
    console.log(version, spec.legacy ? '随包服务已停止，技能内容一致' : '正常退出，技能及用户标识一致');
  } finally {
    if (spec.legacy) await stopLegacy(child);
    else window('stop');
  }
}

async function stopLegacy(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'exit', { signal: AbortSignal.timeout(20000) });
  execFileSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
    timeout: 15000, windowsHide: true, stdio: 'ignore',
  });
  await closed;
}

try {
  mkdirSync(workspace);
  await install(previous, oldHash);
  await launch(previous, 'before');
  await install(current, currentHash);
  await launch(current, 'upgrade');
  await launch(previous, 'rollback');
  await launch(current, 'resume');
  assert.deepEqual(uiFailures, [], '存在未通过的界面验证');
  console.log('完成受保护的升级、回滚和再次进入新版', previous, current, previous, current);
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
