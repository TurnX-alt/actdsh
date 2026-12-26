import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { download, extract, verifyDigest } from '../shell/scripts/prepare-runtime.mjs';

if (process.platform !== 'win32') throw new Error('此验收使用 Windows x64 发行包');
const previous = '0.2.3-alpha.4';
const current = '0.4.0-alpha.2';
const home = mkdtempSync(join(tmpdir(), 'actdsh-'));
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
    const url = version === previous
      ? existsSync(log) && /dsh web:\s+(https?:\/\/\S+)/.exec(readFileSync(log, 'utf8'))?.[1]
      : existsSync(ready) && readFileSync(ready, 'utf8').trim();
    if (url && /^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/.test(url)) return new URL(url).href;
    await wait(500);
  }
  throw new Error('未收到发行版的本机服务地址');
}

async function launch(version) {
  const dir = join(home, version);
  const executable = join(dir, 'actdsh.exe');
  const manifest = join(dir, 'resources/dsh/runtime/node_modules/@deepseek-ai/dsh/package.json');
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).version, version);
  for (const path of [ready, log]) rmSync(path, { force: true });
  const window = action => execFileSync('pwsh.exe', [
    '-NoProfile', '-NonInteractive', '-File', join(import.meta.dirname, 'windows-menu.ps1'),
    '-Executable', executable, '-Action', action, '-TimeoutSeconds', '90', '-ExpectedPid', String(child.pid),
  ], { encoding: 'utf8', windowsHide: true, timeout: 110000 });
  const child = spawn(executable, ['--user-data-dir=' + profile], {
    cwd: dir, stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        /^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|LANG)$/i.test(key))),
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      TEMP: home, TMP: home, ACTDSH_READY_FILE: ready,
    },
  });
  child.stderr.resume();
  try {
    const url = await waitForService(child, version);
    if (process.env.GITHUB_ACTIONS === 'true') console.log('::add-mask::' + url);
    const desktop = JSON.parse(window('window'));
    assert.equal(desktop.pid, child.pid);
    assert.equal(desktop.version, version);
    console.log(desktop.title, desktop.version, 'PID', desktop.pid);
    execFileSync('cmd.exe', ['/d', '/c', 'npm', 'run', 'released'], {
      cwd: import.meta.dirname, env: { ...process.env, ACTDSH_READY_URL: url },
      timeout: 150000, windowsHide: true, stdio: 'inherit',
    });
    if (!initialId) {
      initialId = readFileSync(identity);
      assert.ok(initialId.length);
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, 'SKILL.md'), contents, { flag: 'wx' });
    }
    window('close');
    const [code, signal] = await once(child, 'exit', { signal: AbortSignal.timeout(30000) });
    assert.equal(code, 0, '发行包退出异常 ' + (signal ?? code));
    window('closed');
    assert.ok(readFileSync(identity).equals(initialId), '用户标识变更');
    assert.ok(readFileSync(join(skill, 'SKILL.md'), 'utf8') === contents, '用户技能变更');
    console.log(version, '正常退出，用户标识及技能内容保持一致');
  } finally {
    window('stop');
  }
}

try {
  mkdirSync(profile);
  await install(previous, '6f6515308e710d53c8a3ad70129531856b11da3d1eef48c8cc02b7230e5ac29e');
  await launch(previous);
  await install(current, '70a0d33ff612255c39f812c9b412b4cdd8f9e141ed80a8150640e3ff72684c07');
  await launch(current);
  await launch(previous);
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
