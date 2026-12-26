import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { checkForUpdate, download, rollbackTarget, selectUpdate, stageUpdate } from '../../portable-update.js';
import { fixtureRelease } from './community-fixture.mjs';
import { promotionBody } from './community.mjs';

function release(version) {
  const name = 'actdsh-win-x64-' + version + '.zip';
  const tag = 'dsh-v' + version;
  return {
    tag_name: tag, draft: false, prerelease: version.includes('-'), published_at: '2026-01-01T00:00:00Z',
    assets: [{
      name, state: 'uploaded', size: 120, digest: 'sha256:' + 'a'.repeat(64),
      browser_download_url: 'https://github.com/TurnX-alt/actdsh/releases/download/' + tag + '/' + name,
    }],
  };
}

test('正式版排除草稿与预发布版，预览通道按版本排序，禁止自动降级', () => {
  const releases = [
    { ...release('3.0.0'), draft: true }, { ...release('2.0.0-rc.2'), prerelease: false },
    { ...release('2.0.0'), prerelease: true }, release('2.0.1-alpha.10'), release('2.0.1-alpha.9'), release('1.2.0'),
  ];
  assert.equal(selectUpdate(releases, '1.0.0', false).version, '1.2.0');
  assert.equal(selectUpdate(releases, '1.0.0', true).version, '2.0.1-alpha.10');
  assert.equal(selectUpdate(releases, '1.2.0', false), null);
  assert.equal(selectUpdate(releases, '2.0.2', true), null);
});

test('拒绝错误来源、缺失或未上传完成的资产、无摘要及不合理大小', () => {
  for (const change of [
    { browser_download_url: 'https://example.org/package.zip' }, { name: 'other.zip' },
    { state: 'open' }, { digest: null }, { size: 0 }, { size: 2 ** 32 },
  ]) {
    const record = release('1.0.0');
    Object.assign(record.assets[0], change);
    assert.throws(() => selectUpdate([record], '0.1.0', true), /不完整/);
  }
});

test('社区推荐保留上游预发布提示，正式版和预览通道仍各自选版', async () => {
  const candidate = fixtureRelease('1.1.0-rc.1');
  candidate.body = promotionBody(candidate, 1234);
  const read = () => [release('2.0.0-alpha.1'), release('1.2.0'), candidate];
  const result = await checkForUpdate('community', '1.0.0', read);
  const zip = candidate.assets.find((asset) => asset.name.endsWith('.zip'));
  assert.match(result.message, /社区稳定版 1\.1\.0-rc\.1.*上游预发布版/);
  assert.equal(result.update.url, zip.browser_download_url);
  assert.equal(result.update.digest, zip.digest.slice(7));
  assert.equal(result.update.size, zip.size);
  assert.equal((await checkForUpdate('official', '1.0.0', read)).update.version, '1.2.0');
  assert.equal((await checkForUpdate('preview', '1.0.0', read)).update.version, '2.0.0-alpha.1');
  for (const version of ['1.1.0-rc.1', '1.1.0', '1.2.0']) {
    const unchanged = await checkForUpdate('community', version, read);
    assert.equal(unchanged.update, undefined);
    assert.equal(unchanged.message, '没有更新的社区稳定版');
  }
});

test('无社区推荐、无法联网或已推荐的附件被替换时不回退到最新预发布版', async () => {
  const preview = release('2.0.0-rc.1');
  const empty = await checkForUpdate('community', '1.0.0', () => [preview]);
  assert.equal(empty.update, undefined);
  assert.equal(empty.message, '暂无社区稳定版');
  await assert.rejects(checkForUpdate('community', '1.0.0', () => { throw new Error('连接中断'); }), /连接中断/);
  const candidate = fixtureRelease('1.1.0-rc.1');
  candidate.body = promotionBody(candidate, 1234);
  candidate.assets.find((asset) => asset.name.endsWith('.zip')).digest = 'sha256:' + 'f'.repeat(64);
  await assert.rejects(checkForUpdate('community', '1.0.0', () => [preview, candidate]));
});

function installation(t) {
  const root = mkdtempSync(join(tmpdir(), 'actdsh-update-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const current = join(root, '旧版本 A');
  mkdirSync(join(current, 'resources'), { recursive: true });
  writeFileSync(join(current, 'actdsh.exe'), 'old');
  writeFileSync(join(current, 'resources', 'app.asar'), 'old');
  writeFileSync(join(current, 'keep.txt'), 'user-data');
  return current;
}

function packageBytes(current, extra = '') {
  const archive = join(current, 'test.zip');
  const command = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$archive = [IO.Compression.ZipFile]::Open($env:TEST_ARCHIVE, "Create")',
    'foreach ($name in $env:TEST_FILES.Split("|")) {',
    '  $file = $archive.CreateEntry($name).Open()',
    '  $file.WriteByte(99)',
    '  $file.Dispose()',
    '}',
    '  $writer = [IO.StreamWriter]::new($archive.CreateEntry("resources/dsh/runtime/node_modules/@deepseek-ai/dsh/package.json").Open())',
    '  $writer.Write($env:TEST_PACKAGE)',
    '  $writer.Dispose()',
    '$archive.Dispose()',
  ].join('\n');
  const files = ['actdsh.exe', 'resources/app.asar', 'resources/dsh/runtime/node/node.exe',
    'resources/dsh/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js', 'resources/dsh/runtime/node_modules/pnpm/package.json'];
  if (extra) files.push(extra);
  execFileSync(process.platform === 'win32' ? 'powershell.exe' : 'pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], {
    timeout: 20_000, windowsHide: true,
    env: { ...process.env, TEST_ARCHIVE: archive, TEST_FILES: files.join('|'), TEST_PACKAGE: '{"version":"2.0.0"}' },
  });
  return readFileSync(archive);
}

function metadata(bytes) {
  return { version: '2.0.0', size: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') };
}

async function interruptedTransfer(t, bytes, mode) {
  const offset = Math.floor(bytes.length / 2);
  const server = createServer((req, res) => {
    if (!req.headers.range) {
      res.writeHead(200, { 'Content-Length': bytes.length });
      res.write(bytes.subarray(0, offset), () => setTimeout(() => res.destroy(), 35));
      return;
    }
    if (req.headers.range !== 'bytes=' + offset + '-') return res.writeHead(416).end();
    if (mode === 'restart') return res.writeHead(200).end(bytes);
    const start = mode === 'wrong-offset' ? 0 : offset;
    res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + (bytes.length - 1) + '/' + bytes.length });
    const rest = Buffer.from(bytes.subarray(offset));
    if (mode === 'tampered') rest[0] ^= 1;
    res.end(rest);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/download';
  return download({ url, size: bytes.length }, (options) => request(options.url));
}

test('连接中断后只续传尚未收到的字节，整包校验通过后再安装', async t => {
  const current = installation(t);
  const bytes = packageBytes(current);
  const stream = await interruptedTransfer(t, bytes, 'resume');
  const next = await stageUpdate(current, metadata(bytes), stream);
  assert.equal(readFileSync(next, 'utf8'), 'c');
  assert.equal(readFileSync(join(current, 'keep.txt'), 'utf8'), 'user-data');
});

test('拒绝忽略续传范围、错位和被替换的数据，保留当前版本', async t => {
  const current = installation(t);
  const bytes = Buffer.from('abcdefgh');
  for (const mode of ['restart', 'wrong-offset', 'tampered']) {
    const stream = await interruptedTransfer(t, bytes, mode);
    await assert.rejects(stageUpdate(current, metadata(bytes), stream), mode === 'tampered' ? /SHA256/ : /范围/);
    assert.deepEqual(readdirSync(join(current, '..')), ['旧版本 A']);
  }
});

test('下载截断、超长及内容损坏均不落地，临时目录被回收', async (t) => {
  const current = installation(t);
  const update = metadata(Buffer.from('expected'));
  for (const actual of ['short', 'longer bytes', 'tampered']) {
    await assert.rejects(stageUpdate(current, update, Readable.from([Buffer.from(actual)])), /大小|SHA256/);
    assert.deepEqual(readdirSync(join(current, '..')), ['旧版本 A']);
  }
});

test('同级安装保留原文件，允许回滚，拒绝覆盖和回滚到被替换的旧程序', async (t) => {
  const current = installation(t);
  const bytes = packageBytes(current);
  const next = join(current, '..', 'actdsh-2.0.0');
  await assert.rejects(stageUpdate(current, { ...metadata(bytes), version: '2.1.0' }, Readable.from([bytes])), /版本不一致/);
  assert.deepEqual(readdirSync(join(current, '..')), ['旧版本 A']);
  const exe = await stageUpdate(current, metadata(bytes), Readable.from([bytes]));
  assert.equal(exe, join(next, 'actdsh.exe'));
  assert.equal(readFileSync(exe, 'utf8'), 'c');
  assert.equal(readFileSync(join(current, 'keep.txt'), 'utf8'), 'user-data');
  assert.equal(await rollbackTarget(next), join(current, 'actdsh.exe'));
  await assert.rejects(stageUpdate(current, metadata(bytes), Readable.from([bytes])), /已存在/);
  writeFileSync(join(current, 'resources', 'app.asar'), 'changed');
  await assert.rejects(rollbackTarget(next), /取消回滚/);
});

test('即使摘要正确，压缩包也不能跨目录写入或注入回滚记录', async (t) => {
  for (const name of ['../../outside', 'actdsh-previous.json']) {
    const current = installation(t);
    const bytes = packageBytes(current, name);
    await assert.rejects(stageUpdate(current, metadata(bytes), Readable.from([bytes])), /安全解压|EEXIST/);
    assert.deepEqual(readdirSync(join(current, '..')), ['旧版本 A']);
  }
});
