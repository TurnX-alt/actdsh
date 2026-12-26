import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseVersion } from './lib/version-line.mjs';
import { download, prepareRuntime } from './prepare-runtime.mjs';

const [tag, option] = process.argv.slice(2);
const version = tag?.slice(5);
if (!tag?.startsWith('dsh-v') || !parseVersion(version) ||
    (option && option !== '--prepared') || (process.env.DSH_VERSION && process.env.DSH_VERSION !== version)) {
  throw new Error('请传入与目标版本一致的 dsh-v<版本> 标签');
}

const shell = join(import.meta.dirname, '..');
const runtime = join(shell, 'runtime');
const windows = process.platform === 'win32';
const target = windows ? 'windows-x64' : 'linux-x64';
const common = { cwd: shell, stdio: 'inherit', timeout: 25 * 60 * 1000 };

if (!option) {
  console.log('安装 ' + tag + ' 并校验版本线');
  execFileSync(process.execPath, ['../scripts/pin-upstream.mjs', version], { ...common, cwd: runtime });
  execFileSync(windows ? 'cmd.exe' : 'npm',
    [...(windows ? ['/d', '/c', 'npm'] : []), 'ci', '--no-audit', '--no-fund', '--ignore-scripts'], common);
}
const manifest = join(runtime, 'upstream-versions.json');
const versions = JSON.parse(readFileSync(manifest, 'utf8'));
if (versions.tag !== version || versions.pinned['@deepseek-ai/dsh'] !== version) {
  throw new Error('安装清单与目标版本不一致');
}

console.log('内嵌官方 Node 运行时');
const node = await prepareRuntime(runtime);
const bin = join(runtime, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
execFileSync(node, [bin, '--help'], { cwd: runtime, timeout: 60000, stdio: ['ignore', 'ignore', 'inherit'] });

mkdirSync(join(shell, 'build'), { recursive: true });
download('https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/' + tag + '/apps/web/public/favicon.svg',
  join(shell, 'build', 'favicon.svg'));
execFileSync(process.execPath, ['scripts/make-icon.mjs', 'build/favicon.svg', 'build/icon.png'], common);
copyFileSync(join(shell, 'build', 'icon.png'), join(shell, 'icon.png'));

console.log('打包 ' + target);
execFileSync(process.execPath, [
  'node_modules/electron-builder/cli.js', '--publish', 'never', '--x64', '-c.extraMetadata.version=' + version,
  ...(windows ? [] : ['--dir']),
], common);
if (!windows) {
  const archive = 'actdsh-linux-x64-' + version + '.tar.gz';
  copyFileSync(join(shell, 'actdsh.apparmor'), join(shell, 'dist', 'linux-unpacked', 'actdsh.apparmor'));
  console.log('压缩 Linux 便携包 ' + archive);
  execFileSync('tar', ['--transform=s,^linux-unpacked,actdsh,', '-czf', archive, 'linux-unpacked'],
    { ...common, cwd: join(shell, 'dist') });
}
copyFileSync(manifest, join(shell, 'dist', 'upstream-versions-' + target + '.json'));
