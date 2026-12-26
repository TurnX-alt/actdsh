import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { extract, verifyDigest } from '../prepare-runtime.mjs';

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'actdsh packaging '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('系统归档工具在带空格的目录展开 Node 和桌面成品，保留入口位置', t => {
  const dir = workspace(t);
  const windows = process.platform === 'win32';
  const tar = windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  const node = windows ? 'node.exe' : 'bin/node';
  const app = windows ? 'actdsh.exe' : 'actdsh';
  for (const [name, file, prefix] of [['node', node, 'node-dist'], ['desktop', app, windows ? '' : 'actdsh-linux']]) {
    const archive = join(dir, name + (windows ? '.zip' : '.tar.gz'));
    const source = join(dir, name + ' source');
    mkdirSync(join(source, prefix, 'bin'), { recursive: true });
    writeFileSync(join(source, prefix, file), name);
    execFileSync(tar, [windows ? '-acf' : '-czf', archive, '-C', source, prefix || file], { timeout: 15000 });
    const dest = join(dir, name);
    extract(archive, dest, prefix ? 1 : 0);
    assert.equal(readFileSync(join(dest, file), 'utf8'), name);
  }
});

test('发行包内容变化必须阻止安装', async t => {
  const archive = join(workspace(t), 'archive');
  const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  writeFileSync(archive, 'abc');
  await verifyDigest(archive, sha256);
  writeFileSync(archive, 'abcd');
  await assert.rejects(verifyDigest(archive, sha256), /SHA-256/);
});

test('标签与目标版本不一致时，在安装依赖之前退出', () => {
  const command = join(import.meta.dirname, '..', 'package-desktop.mjs');
  const result = spawnSync(process.execPath, [command, 'dsh-v0.4.0-alpha.1', '--prepared'], {
    env: { ...process.env, DSH_VERSION: '0.4.0-alpha.2' }, timeout: 5000, encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /与目标版本一致/);
});
