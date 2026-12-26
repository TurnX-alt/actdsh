import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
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
const profile = join(home, 'profile');
const ready = join(home, 'ready');
const log = join(profile, 'dsh.log');
const identity = join(home, '.dsh', '.anonymous-user-id');
const skill = join(home, '.dsh', 'skills', 'release-check');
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

async function waitForService(child, version) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline && child.exitCode === null) {
    const url = !existsSync(ready)
      ? existsSync(log) && /dsh web:\s+(https?:\/\/\S+)/.exec(readFileSync(log, 'utf8'))?.[1]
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
  const diagnostics = existsSync(log) ? readFileSync(log, 'utf8') : '';
  const events = diagnostics.match(/(?:ERR_[A-Z_]+|EACCES|ENOENT|[a-zA-Z]+Error|unknown option|Cannot find (?:module|package)|dsh web:|localhost|127\.0\.0\.1|@deepseek-ai\/[\w-]+|\b[a-z.]+ is not a function|not supported|permission denied|invalid config|already exists|failed to load|unrecognized|missing dependency)/gi);
  throw new Error('未收到发行版的本机服务地址 ' + version + ' ' + [...new Set(events)].slice(0, 20).join(' '));
}

async function launch(version, stage) {
  console.log('切换阶段', stage, version);
  const dir = join(home, version);
  const executable = join(dir, 'actdsh.exe');
  const runtime = join(dir, 'resources/dsh/runtime');
  const manifest = join(runtime, 'node_modules/@deepseek-ai/dsh/package.json');
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).version, version);
  for (const path of [ready, log]) rmSync(path, { force: true });
  const window = action => execFileSync('pwsh.exe', [
    '-NoProfile', '-NonInteractive', '-File', join(import.meta.dirname, 'windows-menu.ps1'),
    '-Executable', executable, '-Action', action, '-TimeoutSeconds', '90', '-ExpectedPid', String(child.pid),
  ], { encoding: 'utf8', windowsHide: true, timeout: 110000 });
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|LANG)$/i.test(key))),
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TEMP: home, TMP: home, ACTDSH_READY_FILE: ready,
  };
  const ctx = { home, workspace, runtime, env, version, stage, state };
  await preparePlugin(ctx);
  await beforeLaunch(ctx);
  const child = spawn(executable, ['--user-data-dir=' + profile], {
    cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], env,
  });
  child.stderr.resume();
  try {
    const url = await waitForService(child, version);
    if (process.env.GITHUB_ACTIONS === 'true') console.log('::add-mask::' + url);
    const desktop = JSON.parse(window('window'));
    assert.equal(desktop.pid, child.pid);
    assert.equal(desktop.version, version);
    console.log(desktop.title, desktop.version, 'PID', desktop.pid);
    ctx.url = url;
    await checkPlugin(ctx);
    await checkSession(ctx);
    try {
      execFileSync('cmd.exe', ['/d', '/c', 'npm', 'run', 'released'], {
        cwd: import.meta.dirname, env: {
          ...process.env, ACTDSH_READY_URL: url, ACTDSH_SESSION_TITLE: state.title, ACTDSH_SOURCE_VERSION: version,
          ACTDSH_SESSION_MESSAGE: state.message, ACTDSH_MIGRATION_STAGE: stage,
        },
        timeout: 150000, windowsHide: true, stdio: 'inherit',
      });
    } catch (error) {
      if (error.status !== 1) throw error;
      console.error(stage, version, '界面验证失败，继续收集后续阶段证据');
      uiFailures.push(stage);
    }
    if (!initialId && version !== '0.1.0-rc.7') {
      initialId = readFileSync(identity);
      assert.ok(initialId.length);
    }
    if (stage === 'before') {
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, 'SKILL.md'), contents, { flag: 'wx' });
    }
    window('close');
    const [code, signal] = await once(child, 'exit', { signal: AbortSignal.timeout(30000) });
    assert.equal(code, 0, '发行包退出异常 ' + (signal ?? code));
    window('closed');
    if (initialId) assert.ok(readFileSync(identity).equals(initialId), '用户标识变更');
    assert.ok(readFileSync(join(skill, 'SKILL.md'), 'utf8') === contents, '用户技能变更');
    console.log(version, '正常退出，技能内容一致', initialId ? '用户标识保持一致' : '初版未提供用户标识');
  } finally {
    window('stop');
  }
}

try {
  mkdirSync(profile);
  mkdirSync(workspace);
  await install(previous, oldHash);
  await launch(previous, 'before');
  await install(current, currentHash);
  await launch(current, 'upgrade');
  await launch(previous, 'rollback');
  assert.deepEqual(uiFailures, [], '存在未通过的界面验证');
  console.log('完成跨版本迁移验证', previous, current, previous);
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
