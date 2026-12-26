import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { launchSpec, prepareProfile, profilePath } from '../../../tools/portable-switch.mjs';

const previous = '0.1.3-alpha.2';
const current = '0.4.0-alpha.2';
const read = path => readFileSync(path, 'utf8');
const link = (target, path) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');

function setup(t) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'portable switch ')));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(home, '.dsh');
  mkdirSync(source);
  writeFileSync(join(source, 'workspace.json'), 'original');
  return { home, source, switchTo: mode => prepareProfile(mode, source, previous, current) };
}

test('升级与回滚隔离用户写入，再次进入新版能读到升级后的记录', t => {
  const { source, switchTo } = setup(t);
  const file = dir => join(dir, 'workspace.json');
  assert.throws(() => switchTo('resume'));
  const next = switchTo('upgrade');
  assert.equal(next, profilePath('resume', source, previous, current));
  assert.equal(read(file(next)), 'original');
  writeFileSync(file(next), 'migrated');
  assert.throws(() => switchTo('upgrade'));
  const restored = switchTo('rollback');
  assert.equal(restored, source);
  assert.equal(read(file(restored)), 'original');
  writeFileSync(file(restored), 'older edit');
  assert.equal(read(file(switchTo('resume'))), 'migrated');
  assert.equal(read(file(switchTo('rollback'))), 'older edit');
});

test('保留插件目录链接，写入只进入新副本，不回写旧插件文件', t => {
  const { source, switchTo } = setup(t);
  const target = join('profiles', 'web', 'node_modules', '.pnpm', 'bundle', 'node_modules', 'bundle');
  const alias = join('profiles', 'web', 'node_modules', 'bundle');
  mkdirSync(join(source, target), { recursive: true });
  writeFileSync(join(source, target, 'settings'), 'blue');
  link(join(source, target), join(source, alias));
  const next = switchTo('upgrade');
  assert.equal(realpathSync.native(join(next, alias)), realpathSync.native(join(next, target)));
  writeFileSync(join(next, alias, 'settings'), 'green');
  assert.equal(read(join(source, target, 'settings')), 'blue');
  assert.equal(read(join(next, target, 'settings')), 'green');
});

test('外部链接使换版中止，清理未完成的临时目录后可以重新升级', t => {
  const { home, source, switchTo } = setup(t);
  const outside = join(home, 'external');
  mkdirSync(outside);
  writeFileSync(join(outside, 'record'), 'keep');
  const path = join(source, 'link');
  link(outside, path);
  const names = readdirSync(home);
  assert.throws(() => switchTo('upgrade'));
  assert.deepEqual(readdirSync(home), names);
  assert.equal(read(join(outside, 'record')), 'keep');
  unlinkSync(path);
  assert.equal(read(join(switchTo('upgrade'), 'workspace.json')), 'original');
});

test('旧版自动生成的运行时索引不带入新版，指向同一位置的用户插件链接仍被拒绝', t => {
  const { home, source } = setup(t);
  const old = join(home, 'previous');
  const runtime = join(old, 'resources/dsh/runtime/node_modules');
  const dep = join(runtime, '@deepseek-ai', 'dsh');
  const generated = join('profiles', 'node_modules', '@deepseek-ai');
  const plugins = join(source, 'profiles', 'web', 'node_modules');
  for (const dir of [dep, join(source, generated), plugins]) mkdirSync(dir, { recursive: true });
  const cache = join(generated, 'dsh');
  link(dep, join(source, cache));
  const user = join(plugins, 'user-plugin');
  link(dep, user);
  const upgrade = () => prepareProfile('upgrade', source, previous, current, old);
  assert.throws(upgrade, /以外的链接/);
  unlinkSync(user);
  const copy = upgrade();
  assert.ok(!existsSync(join(copy, cache)));
  assert.equal(realpathSync.native(join(source, cache)), realpathSync.native(dep));
});

test('拒绝错误版本、指向其他用户资料的目录以及已被替换的副本', t => {
  const { home, source, switchTo } = setup(t);
  for (const bad of [previous, '0.1.2', '../other', '1.0.0..2', '2.0.0-rc.01']) {
    assert.throws(() => prepareProfile('upgrade', source, previous, bad));
  }
  assert.throws(() => prepareProfile('upgrade', home, previous, current));
  const redirected = join(home, 'alias');
  link(home, redirected);
  assert.throws(() => prepareProfile('upgrade', join(redirected, '.dsh'), previous, current));
  unlinkSync(redirected);
  const next = switchTo('upgrade');
  const saved = join(dirname(next), 'moved');
  renameSync(next, saved);
  mkdirSync(next);
  assert.throws(() => switchTo('resume'));
  assert.equal(read(join(saved, 'workspace.json')), 'original');
  assert.ok(existsSync(join(source, 'workspace.json')));
});

test('最早发行版通过随包网页入口启动，后续版本使用独立的桌面配置目录', t => {
  const { home, source } = setup(t);
  const dir = join(home, 'portable');
  const runtime = join(dir, 'resources/dsh/runtime');
  const pkg = join(runtime, 'node_modules/@deepseek-ai/dsh');
  const manifest = join(pkg, 'package.json');
  const bin = join(pkg, 'lib', 'bin.js');
  const node = join(runtime, 'node', 'node.exe');
  mkdirSync(dirname(bin), { recursive: true });
  mkdirSync(dirname(node));
  writeFileSync(node, 'node');
  writeFileSync(bin, 'bin');
  const setVersion = version => writeFileSync(manifest, JSON.stringify({ name: '@deepseek-ai/dsh', version }));
  setVersion('0.1.0-rc.7');
  assert.deepEqual(launchSpec(dir, '0.1.0-rc.7', source), { command: node, args: [bin, 'web'], legacy: true });
  assert.throws(() => launchSpec(dir, current, source));
  setVersion(current);
  assert.throws(() => launchSpec(dir, current, source));
  writeFileSync(join(dir, 'actdsh.exe'), 'app');
  const spec = launchSpec(dir, current, source);
  assert.equal(spec.legacy, false);
  assert.equal(spec.command, join(dir, 'actdsh.exe'));
  assert.deepEqual(spec.args, ['--user-data-dir=' + join(home, '.actdsh-electron')]);
});
