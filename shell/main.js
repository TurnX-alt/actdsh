const { app, BrowserWindow, dialog, nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createInterface } = require('node:readline');

// dsh 官方默认端口为 3080；被打包版用户可能残留冲突进程，故依次回退 3081-3099，最后交给 OS 分配（0）。
const PORT_CANDIDATES = [];
for (let p = 3080; p <= 3099; p += 1) PORT_CANDIDATES.push(p);
const READY_TIMEOUT_MS = 180000; // 首启含 profile 初始化与安全软件扫描，慢机留足余量
// 官方就绪信号：stdout 打印 "dsh web: http://127.0.0.1:<port>"。
const URL_PATTERN = /dsh web:\s+(https?:\/\/\S+)/;

let dshChild = null;
let mainWindow = null;
let logStream = null;

const readyFile = process.env.ACTDSH_READY_FILE;
if (readyFile) {
  const profile = app.commandLine.getSwitchValue('user-data-dir');
  if (!path.isAbsolute(profile) || !path.isAbsolute(readyFile)) throw new Error('验收需要独立的绝对目录和就绪文件路径');
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  delete process.env.ACTDSH_READY_FILE;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
}
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function resourcesBase() {
  // extraResources 以 from=项目根、filter=runtime/** 拷入：打包内实际落点为 resources/dsh/runtime/。
  // （electron-builder 硬性排除任何拷贝源的根级 node_modules，故运行时载荷必须嵌套一层。）
  return app.isPackaged
    ? path.join(process.resourcesPath, 'dsh', 'runtime')
    : path.join(__dirname, 'runtime');
}

function resolveDshBin() {
  return path.join(resourcesBase(), 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
}

function resolvePnpmBin() {
  const root = path.join(resourcesBase(), 'node_modules', 'pnpm');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const entry = path.resolve(root, manifest.bin.pnpm);
  if (!entry.startsWith(root + path.sep) || !fs.statSync(entry).isFile()) throw new Error('便携包缺少 pnpm 入口');
  return entry;
}

// 内嵌官方 Node 运行时（构建期从 nodejs.org 下载对应平台发行版）。
// dsh 的原生模块（koffi 等）与目录对话框 worker 都以官方 Node 为基准；用它替代
// ELECTRON_RUN_AS_NODE，行为与官方 CLI 完全对齐（此前目录选择器故障即源于此）。
function resolveNodeBin() {
  return process.platform === 'win32'
    ? path.join(resourcesBase(), 'node', 'node.exe')
    : path.join(resourcesBase(), 'node', 'bin', 'node');
}

// dsh 的插件管理（dsh plugin）是 pnpm 的前转器，会 spawnSync('pnpm')。
// 为零环境用户内置 pnpm：在 userData/shims 生成垫片脚本，仅对子进程 PATH 前置注入。
function ensurePnpmShims() {
  const shimDir = path.join(app.getPath('userData'), 'shims');
  fs.mkdirSync(shimDir, { recursive: true });
  const pnpmBin = resolvePnpmBin();
  const nodeBin = resolveNodeBin();
  if (process.platform === 'win32') {
    // spawnSync(..., { shell: true }) 经 cmd 解析，.cmd 垫片可被命中。
    const quote = (file) => '"' + file.replaceAll('%', '%%') + '"';
    fs.writeFileSync(path.join(shimDir, 'pnpm.cmd'),
      '@echo off\r\nsetlocal DisableDelayedExpansion\r\nchcp 65001 >nul\r\n' + quote(nodeBin) + ' ' + quote(pnpmBin) + ' %*\r\n');
  } else {
    const shim = path.join(shimDir, 'pnpm');
    const quote = (file) => "'" + file.replaceAll("'", "'\\''") + "'";
    fs.writeFileSync(shim, '#!/bin/sh\nexec ' + quote(nodeBin) + ' ' + quote(pnpmBin) + ' "$@"\n');
    fs.chmodSync(shim, 0o755);
  }
  return shimDir;
}

function probeFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function pickPort() {
  for (const port of PORT_CANDIDATES) {
    if (await probeFree(port)) return port;
  }
  return 0; // OS 分配；实际端口从官方 URL 就绪行解析。
}

function openLog() {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  const logPath = path.join(dir, 'dsh.log');
  logStream = fs.createWriteStream(logPath, { flags: 'w' });
  return logPath;
}

function startDsh(port, logPath, onReady, usedNoOpen = true) {
  const shimDir = ensurePnpmShims();
  const env = {
    ...process.env,
    PATH: shimDir + path.delimiter + (process.env.PATH ?? process.env.Path ?? ''),
  };
  const args = [resolveDshBin(), 'web', '--port', String(port)];
  if (usedNoOpen) args.push('--no-open');
  dshChild = spawn(resolveNodeBin(), args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    // POSIX 下让子进程成为进程组组长，退出时可整组回收（dsh 会再派生沙箱/worker 子进程）。
    detached: process.platform !== 'win32',
  });
  let unknownOption = false;
  const onLine = (line) => {
    if (app.isQuitting) return;
    if (line.includes('unknown option')) unknownOption = true;
    const match = URL_PATTERN.exec(line);
    if (match) {
      onReady(match[1]);
      line = 'dsh web: 已收到就绪信号';
    }
    logStream.write(line + '\n');
    process.stdout.write(line + '\n');
  };
  for (const input of [dshChild.stdout, dshChild.stderr]) createInterface({ input }).on('line', onLine);
  dshChild.on('error', (err) => {
    if (!app.isQuitting) {
      dialog.showErrorBox('dsh 服务启动失败', String(err && err.message ? err.message : err) + '\n日志：' + logPath);
      app.quit();
    }
  });
  dshChild.on('exit', (code) => {
    if (app.isQuitting) return;
    if (usedNoOpen && unknownOption) {
      logStream.write('actdsh: 该 dsh 版本不支持 --no-open，已回退为不带该参数重启。\n');
      startDsh(port, logPath, onReady, false);
      return;
    }
    dialog.showErrorBox('dsh 服务已退出',
      '后台 dsh 进程异常退出（退出码 ' + code + '）。\n日志：' + logPath);
    app.quit();
  });
}

// 退出时整树回收后台 dsh：只杀直接子进程会留下 dsh 自己派生的孙进程（用户实测"关窗后半天清不干净"）。
function killDshTree() {
  if (!dshChild || dshChild.pid === undefined) return;
  const pid = dshChild.pid;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try { process.kill(-pid, 'SIGTERM'); } catch { dshChild.kill(); }
      setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* 已退出 */ } }, 3000);
    }
  } catch { /* 进程已不存在 */ }
}

// 等待官方 URL 就绪行；它是加载窗口的唯一权威依据（端口 0 时尤其如此）。
function waitReadyUrl(port, logPath) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('等待 dsh 服务就绪超时。\n日志：' + logPath));
    }, READY_TIMEOUT_MS);
    startDsh(port, logPath, (value) => {
      clearTimeout(timer);
      const url = URL.parse(value);
      if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !Number(url.port)
        || (port && Number(url.port) !== port) || url.username || url.password) {
        reject(new Error('dsh 就绪地址与本机服务不一致'));
        return;
      }
      resolve(url.href);
    });
  });
}

// 就绪前的加载页：本地文件（便携版运行环境下 data: URL 加载实测不稳定，故不采用）。
function loadingFile() {
  return path.join(__dirname, 'loading.html');
}

app.whenReady().then(async () => {
  // 应用图标与上游 dsh web 的 favicon 同源（构建期由 scripts/make-icon.mjs 生成 icon.png）。
  const iconPath = path.join(__dirname, 'icon.png');
  if (process.platform === 'darwin' && app.dock && fs.existsSync(iconPath)) {
    try { app.dock.setIcon(nativeImage.createFromPath(iconPath)); } catch { /* 图标缺失不阻塞启动 */ }
  }
  const logPath = openLog();
  try {
    const port = await pickPort();
    mainWindow = new BrowserWindow({
      width: 1440,
      height: 900,
      title: 'actdsh',
      autoHideMenuBar: process.platform !== 'win32' || !app.isPackaged,
      icon: fs.existsSync(iconPath) ? iconPath : undefined,
    });
    await mainWindow.loadFile(loadingFile());
    if (process.platform === 'win32' && app.isPackaged) require('./portable-update').installMenu(mainWindow);
    const url = await waitReadyUrl(port, logPath);
    await mainWindow.loadURL(url).catch(() => { throw new Error('无法载入本机 dsh 界面'); });
    if (readyFile) fs.writeFileSync(readyFile, url + '\n', { flag: 'wx', mode: 0o600 });
  } catch (err) {
    dialog.showErrorBox('启动失败', String(err && err.message ? err.message : err));
    app.isQuitting = true;
    if (dshChild && !dshChild.killed) dshChild.kill();
    app.quit();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  app.isQuitting = true;
  killDshTree();
  if (logStream) logStream.end();
});
