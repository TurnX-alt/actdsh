import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const version = '26.15.1';
const builds = {
  win32: {
    archive: 'win-x64.zip',
    sha256: 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e',
    executable: 'node.exe',
  },
  linux: {
    archive: 'linux-x64.tar.xz',
    sha256: '382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae',
    executable: 'bin/node',
  },
};

export function download(url, path) {
  execFileSync(process.platform === 'win32' ? 'curl.exe' : 'curl', [
    '--disable', '--fail', '--silent', '--show-error', '--location', '--proto', '=https',
    '--retry', '2', '--connect-timeout', '15', '--max-time', '180', '--output', path, url,
  ], { stdio: 'inherit', timeout: 560000 });
}

export function extract(archive, destination, strip = 0) {
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  mkdirSync(destination, { recursive: true });
  execFileSync(tar, ['-xf', archive, '-C', destination, '--strip-components=' + strip], {
    stdio: 'inherit', timeout: 300000,
  });
}

export async function verifyDigest(archive, expected) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('Node 发行包 SHA-256 不匹配');
}

export async function prepareRuntime(runtime) {
  const build = builds[process.platform];
  if (!build || process.arch !== 'x64') throw new Error('仅支持 Windows x64 和 Linux x64');
  const file = 'node-v' + version + '-' + build.archive;
  const temporary = mkdtempSync(join(tmpdir(), 'actdsh-node-'));
  try {
    const archive = join(temporary, file);
    download('https://nodejs.org/dist/v' + version + '/' + file, archive);
    await verifyDigest(archive, build.sha256);
    const destination = join(runtime, 'node');
    extract(archive, destination, 1);
    const node = join(destination, build.executable);
    const installed = execFileSync(node, ['--version'], { encoding: 'utf8', timeout: 15000 }).trim();
    if (installed !== 'v' + version) throw new Error('内嵌 Node 版本不符');
    console.log('内嵌 Node ' + installed + '，发行包 SHA-256 通过');
    return node;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
