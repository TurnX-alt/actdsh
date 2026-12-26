import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { parseVersion } from './lib/version-line.mjs';
import { extract } from './prepare-runtime.mjs';

const root = join(import.meta.dirname, '..', '..');
const ubuntuProfile = process.argv.includes('--ubuntu-profile');
const upgrade = process.argv.includes('--upgrade');
const dist = process.argv.slice(2).find((arg) => !arg.startsWith('--')) ?? join(root, 'shell', 'dist');
const windows = process.platform === 'win32';
if (upgrade && !windows) throw new Error('版本菜单仅在 Windows 便携版可用');
const target = windows ? 'windows-x64' : 'linux-x64';
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const { tag } = readJson(join(dist, 'upstream-versions-' + target + '.json'));
if (!parseVersion(tag) || (process.env.DSH_VERSION && process.env.DSH_VERSION !== tag)) {
  throw new Error('版本清单与待验收版本不一致');
}
const archive = windows ? 'actdsh-win-x64-' + tag + '.zip' : 'actdsh-linux-x64-' + tag + '.tar.gz';
const home = mkdtempSync(join(tmpdir(), 'actdsh-'));
const userData = join(home, 'profile');
const ready = join(home, 'ready');
const app = join(home, 'portable app');
const executable = join(app, windows ? 'actdsh.exe' : 'actdsh');
const runtime = join(app, 'resources', 'dsh', 'runtime');
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|LANG|DISPLAY|XAUTHORITY)$/i.test(name))),
  HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
  XDG_CONFIG_HOME: home, TMP: home, TEMP: home, TMPDIR: home, ACTDSH_READY_FILE: ready,
};

function running(child) {
  return child?.pid && child.exitCode === null && child.signalCode === null;
}

function loadProfile() {
  const restriction = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns';
  if (!ubuntuProfile || !existsSync(restriction) || readFileSync(restriction, 'utf8').trim() !== '1') return;
  if (process.env.GITHUB_ACTIONS !== 'true' || !/^\/tmp\/actdsh-[a-zA-Z0-9]+$/.test(home)) {
    throw new Error('临时配置只适用于托管的 Ubuntu 验收目录');
  }
  const profile = readFileSync(join(app, 'actdsh.apparmor'), 'utf8');
  if (profile !== readFileSync(join(root, 'shell', 'actdsh.apparmor'), 'utf8')) throw new Error('AppArmor 配置不匹配');
  const path = join(home, 'profile.apparmor');
  writeFileSync(path, profile.replace('/opt/actdsh/actdsh', executable).replace('profile actdsh ', 'profile actdsh-' + process.pid + ' '));
  const apply = (mode) => execFileSync('sudo', ['-n', 'apparmor_parser', mode, path], { timeout: 15000, stdio: 'inherit' });
  apply('-a');
  console.log('已为临时目录的桌面程序加载包内 AppArmor 用户命名空间配置');
  return () => apply('-R');
}

async function stop(child) {
  if (!running(child)) return;
  if (windows && child === desktop) {
    const monitor = join(root, 'e2e', 'windows-menu.ps1');
    try {
      execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', monitor,
        '-Executable', executable, '-ExpectedPid', String(child.pid), '-Action', 'close', '-TimeoutSeconds', '5'],
      { timeout: 12000, windowsHide: true });
      const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(20000) });
      if (code !== 0) throw new Error('桌面应用退出异常 ' + code);
      execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', monitor,
        '-Executable', executable, '-Action', 'closed', '-TimeoutSeconds', '15'], { timeout: 25000, windowsHide: true });
      return;
    } catch (error) {
      if (running(child)) child.kill();
      throw error;
    }
  }
  const done = once(child, 'exit', { signal: AbortSignal.timeout(15000) });
  if (windows) {
    execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 10000, stdio: 'ignore' });
  } else {
    process.kill(-child.pid, 'SIGTERM');
    const force = setTimeout(() => {
      if (running(child)) process.kill(-child.pid, 'SIGKILL');
    }, 6000);
    force.unref();
  }
  await done;
}

function checkShim() {
  const cwd = join(userData, 'shims');
  const shim = windows ? 'pnpm.cmd' : 'pnpm';
  if (!existsSync(join(cwd, shim))) throw new Error('缺少 pnpm 垫片');
  const version = execFileSync(windows ? 'cmd.exe' : './pnpm',
    windows ? ['/d', '/c', '.\\pnpm.cmd', '--version'] : ['--version'],
    { cwd, env, encoding: 'utf8', timeout: 30000 }).trim();
  if (version !== readJson(join(runtime, 'package.json')).dependencies.pnpm) {
    throw new Error('pnpm 垫片返回的版本与打包清单不一致');
  }
  console.log('已通过垫片运行 pnpm ' + version);
}

async function waitReady(child) {
  const limit = Date.now() + 240000;
  while (Date.now() < limit) {
    if (!running(child)) throw new Error('桌面应用在加载完成前退出 ' + (child.signalCode ?? child.exitCode));
    if (existsSync(ready)) {
      const value = readFileSync(ready, 'utf8');
      if (value.endsWith('\n')) {
        const url = new URL(value.trim());
        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) {
          throw new Error('就绪地址不是本机服务');
        }
        return url.href;
      }
    }
    await sleep(500);
  }
  throw new Error('240 秒内未收到桌面窗口加载成功的信号');
}

let desktop;
let tests;
let unloadProfile;
try {
  console.log('从归档启动 ' + archive);
  extract(join(dist, archive), app, windows ? 0 : 1);
  mkdirSync(userData);
  if (readJson(join(runtime, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')).version !== tag) {
    throw new Error('归档中 dsh 的版本与构建清单不一致');
  }
  unloadProfile = loadProfile();
  desktop = spawn(executable, ['--user-data-dir=' + userData, ...(upgrade ? ['--force-renderer-accessibility'] : [])], {
    cwd: app, env, stdio: ['ignore', 'ignore', 'pipe'], detached: !windows,
  });
  desktop.stderr.setEncoding('utf8');
  desktop.stderr.on('data', (text) => {
    for (const line of text.split(/\r?\n/)) {
      if (/FATAL:|[Ss]andbox|[Nn]amespace|shared libraries|DISPLAY|X server/.test(line) && !/https?:|token|key=|secret/i.test(line)) {
        console.error('Electron · ' + line.slice(0, 360));
      }
    }
  });
  await once(desktop, 'spawn');
  const url = await waitReady(desktop);
  if (process.env.GITHUB_ACTIONS === 'true') console.log('::add-mask::' + url);
  checkShim();
  tests = spawn(windows ? 'cmd.exe' : 'npm',
    [...(windows ? ['/d', '/c', 'npm'] : []), '--prefix', 'e2e', 'run', upgrade ? 'upgrade' : 'desktop'], {
      cwd: root, stdio: 'inherit', detached: !windows,
      env: { ...process.env, ACTDSH_READY_URL: url, ...(upgrade ? {
        ACTDSH_UPGRADE_HOME: home, ACTDSH_UPGRADE_SOURCE: app,
      } : {}) },
    });
  const [code] = await once(tests, 'exit', { signal: AbortSignal.timeout(upgrade ? 6060000 : 300000) });
  if (code !== 0 || (upgrade ? running(desktop) : !running(desktop))) throw new Error('桌面成品界面验收未通过');
  console.log(target + ' ' + tag + (upgrade ? ' 升级及回滚验证通过' : ' 启动、界面和插件管理器验证通过'));
} finally {
  try {
    await Promise.all([stop(tests), stop(desktop)]);
  } finally {
    unloadProfile?.();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
