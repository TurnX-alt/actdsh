import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const runtimePath = 'resources/dsh/runtime';
const packagePath = 'node_modules/@deepseek-ai/dsh';
const marker = 'actdsh-profile.json';

function versionParts(version) {
  if (typeof version !== 'string' || version.length > 64 ||
      !/^\d+\.\d+\.\d+(?:-[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/.test(version)) {
    throw new Error('版本号无效');
  }
  const fields = version.split(/-(.*)/s);
  const parts = [...fields[0].split('.'), ...(fields[1]?.split('.') ?? [])];
  if (parts.some(part => /^0\d+$/.test(part))) throw new Error('版本号包含无效的前导零');
  return parts;
}

function earlier(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i], y = right[i];
    if (x === y) continue;
    if (/^\d+$/.test(x)) return !/^\d+$/.test(y) || BigInt(x) < BigInt(y);
    return !/^\d+$/.test(y) && x < y;
  }
  if (left.length === 3 || right.length === 3) return left.length > right.length;
  return left.length < right.length;
}

export function profilePath(mode, source, previous, current) {
  if (!isAbsolute(source) || basename(source) !== '.dsh' || !earlier(previous, current)) {
    throw new Error('需要原始 .dsh 绝对路径和从旧到新的两个版本');
  }
  if (mode === 'rollback') return resolve(source);
  if (mode !== 'upgrade' && mode !== 'resume') throw new Error('请选择 upgrade、rollback 或 resume');
  return join(dirname(resolve(source)), '.actdsh-' + previous + '-to-' + current, '.dsh');
}

function directory(path) {
  if (!isAbsolute(path)) throw new Error('目录路径必须是绝对路径');
  for (let at = resolve(path); at !== dirname(at); at = dirname(at)) {
    if (!lstatSync(at).isDirectory()) throw new Error('目录链不能经过链接或重解析点');
  }
  return realpathSync.native(path);
}

function file(path) {
  const info = lstatSync(path);
  if (!info.isFile() || !info.size) throw new Error('文件为空或类型不受支持');
  return path;
}

function identity(path) {
  const info = lstatSync(path, { bigint: true });
  return String(info.dev) + '/' + String(info.ino);
}

function generatedDependency(subpath, target, oldDir) {
  if (!oldDir) return false;
  const parts = subpath.split(sep);
  if (parts[0] !== 'profiles' || parts[1] !== 'node_modules') return false;
  if (parts.length !== (parts[2]?.startsWith('@') ? 4 : 3)) return false;
  const relativeTarget = relative(join(oldDir, runtimePath), target);
  if (isAbsolute(relativeTarget) || !relativeTarget.startsWith('node_modules' + sep)) return false;
  const segments = relativeTarget.split(sep);
  return segments.slice(segments.lastIndexOf('node_modules') + 1).join(sep) === parts.slice(2).join(sep);
}

function copyProfile(source, temporary, published, oldDir) {
  const directories = new Set();
  const links = [];
  function visit(subpath) {
    const current = join(source, subpath);
    const dest = join(temporary, subpath);
    const info = lstatSync(current);
    if (info.isSymbolicLink()) {
      const raw = readlinkSync(current);
      const target = resolve(dirname(current), raw.replace(/^\\\\\?\\([A-Za-z]:\\)/, '$1'));
      const inside = relative(source, target);
      if (!inside || isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep)) {
        if (generatedDependency(subpath, target, oldDir)) return;
        throw new Error('发现指向用户资料以外的链接，已中止复制');
      }
      links.push({ dest, inside });
    } else if (info.isDirectory()) {
      directories.add(subpath);
      mkdirSync(dest, { mode: 0o700 });
      for (const name of readdirSync(current)) visit(join(subpath, name));
    } else if (info.isFile()) {
      copyFileSync(current, dest, constants.COPYFILE_EXCL);
    } else {
      throw new Error('资料目录包含不支持的特殊文件');
    }
  }
  visit('');
  for (const { dest, inside } of links) {
    if (!directories.has(inside)) throw new Error('只允许指向资料中实际目录的链接');
    if (process.platform === 'win32') symlinkSync(join(published, inside), dest, 'junction');
    else symlinkSync(relative(dirname(dest), join(temporary, inside)), dest, 'dir');
  }
}

export function prepareProfile(mode, source, previous, current, oldDir) {
  const target = profilePath('upgrade', source, previous, current);
  const selected = profilePath(mode, source, previous, current);
  const root = dirname(target);
  const original = directory(source);
  const binding = data => JSON.stringify({
    original, previous, current, sourceId: identity(original), copyId: identity(data),
  });
  if (mode === 'upgrade') {
    if (lstatSync(root, { throwIfNoEntry: false })) throw new Error('新版资料已存在，请用 resume 继续，不会覆盖');
    const temp = mkdtempSync(root + '.tmp-');
    try {
      const copy = join(temp, '.dsh');
      copyProfile(original, copy, target, oldDir);
      writeFileSync(join(temp, marker), binding(copy), { flag: 'wx', mode: 0o600 });
      if (lstatSync(root, { throwIfNoEntry: false })) throw new Error('目标已存在，已取消换版');
      renameSync(temp, root);
    } catch (error) {
      rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
      throw error;
    }
  }
  directory(target);
  if (readFileSync(file(join(root, marker)), 'utf8') !== binding(target)) {
    throw new Error('资料目录与换版记录不符，已取消启动');
  }
  return selected;
}

function packageVersion(dir) {
  const pkg = directory(join(dir, runtimePath, packagePath));
  const manifest = JSON.parse(readFileSync(file(join(pkg, 'package.json')), 'utf8'));
  if (manifest.name !== '@deepseek-ai/dsh') throw new Error('未找到 dsh 应用清单');
  versionParts(manifest.version);
  return manifest.version;
}

export function launchSpec(dir, version, dataDir) {
  if (packageVersion(dir) !== version) throw new Error('应用版本与换版记录不一致');
  const runtime = join(dir, runtimePath);
  const node = file(join(directory(join(runtime, 'node')), 'node.exe'));
  const bin = file(join(directory(join(runtime, packagePath, 'lib')), 'bin.js'));
  if (version === '0.1.0-rc.7') return { command: node, args: [bin, 'web'], legacy: true };
  return {
    command: file(join(dir, 'actdsh.exe')),
    args: ['--user-data-dir=' + join(dirname(dataDir), '.actdsh-electron')],
    legacy: false,
  };
}

function checkIdle(oldDir, newDir) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "if ([Diagnostics.Process]::GetProcessesByName('actdsh').Length) { 'busy'; exit 0 }",
    "foreach ($item in [Diagnostics.Process]::GetProcessesByName('node')) {",
    "  if ($item.Id -eq [int]$env:SWITCH_PID -or $item.HasExited) { continue }",
    "  if ($item.MainModule.FileName -in @($env:SWITCH_OLD, $env:SWITCH_NEW)) { 'busy'; exit 0 }",
    '}',
    "'ready'",
  ].join('\n');
  const result = execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env, SWITCH_PID: String(process.pid),
        SWITCH_OLD: join(oldDir, runtimePath, 'node/node.exe'), SWITCH_NEW: join(newDir, runtimePath, 'node/node.exe'),
      },
    });
  if (result.trim() !== 'ready') throw new Error('请先关闭正在运行的 actdsh 和随包 dsh');
}

let phase = '检查目录';

async function main() {
  if (process.platform !== 'win32') throw new Error('此入口仅适用于 Windows 便携包');
  const [mode, oldPath, newPath] = process.argv.slice(2);
  if (!oldPath || !newPath || process.argv.length !== 5) {
    throw new Error('用法 node portable-switch.mjs upgrade|rollback|resume <旧版目录> <新版目录>');
  }
  const oldDir = directory(resolve(oldPath)), newDir = directory(resolve(newPath));
  const previous = packageVersion(oldDir), current = packageVersion(newDir);
  const source = directory(process.env.DSH_HOME || join(homedir(), '.dsh'));
  const data = profilePath(mode, source, previous, current);
  const rollback = mode === 'rollback';
  const dir = rollback ? oldDir : newDir;
  const spec = launchSpec(dir, rollback ? previous : current, data);
  phase = '锁定资料';
  const lock = createServer(socket => socket.destroy());
  const name = createHash('sha256').update(source.toLowerCase()).digest('hex');
  lock.listen('\\\\.\\pipe\\actdsh-switch-' + name);
  await once(lock, 'listening');
  try {
    phase = '检查进程';
    checkIdle(oldDir, newDir);
    phase = '准备资料';
    const dataDir = prepareProfile(mode, source, previous, current, oldDir);
    phase = '启动应用';
    const version = rollback ? previous : current;
    console.log('启动 ' + version + (rollback ? '，使用旧版原资料。' : '，使用新版独立资料。'));
    if (spec.legacy) console.log('此版本使用随包 dsh 网页入口。退出时请按 Ctrl+C。');
    const child = spawn(spec.command, spec.args, {
      cwd: dir, env: { ...process.env, DSH_HOME: dataDir }, stdio: spec.legacy ? 'inherit' : 'ignore',
    });
    if (spec.legacy) process.on('SIGINT', () => {});
    const [code, signal] = await once(child, 'exit');
    if (code !== 0 && !(spec.legacy && signal === 'SIGINT')) throw new Error('应用未正常退出，请检查该版本启动日志');
  } finally {
    lock.close();
  }
}

if (import.meta.main) {
  main().catch(error => {
    const reason = error.code === 'EADDRINUSE' ? '此用户已有换版进程，请先退出。'
      : error.code || !(error instanceof Error) || error.constructor !== Error || error.cmd
        ? '操作失败。请检查目录、程序完整性、进程状态和可用空间。' : error.message;
    const code = [error.code, error.syscall, error.status, error.name].filter(value =>
      value !== undefined && /^[a-zA-Z0-9_-]{1,38}$/.test(String(value))).join(' ');
    console.error(phase, code, reason);
    process.exitCode = 1;
  });
}
