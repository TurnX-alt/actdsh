import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const source = join(import.meta.dirname, 'plugin');
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const { name, version: pluginVersion } = readJson(join(source, 'package.json'));

function install({ home, runtime, env }, profile, setting) {
  const tools = join(home, 'plugin-tools');
  mkdirSync(tools);
  cpSync(source, join(tools, 'package'), { recursive: true });
  const archives = join(home, '.dsh', 'archives');
  mkdirSync(archives, { recursive: true });
  const archive = name + '-' + pluginVersion + '.tgz';
  execFileSync(join(process.env.SystemRoot, 'System32/tar.exe'), ['-czf', join(archives, archive), 'package'], {
    cwd: tools, env, timeout: 15000, windowsHide: true, stdio: 'pipe',
  });
  const node = join(runtime, 'node', 'node.exe');
  const pnpm = join(runtime, 'node_modules', 'pnpm');
  const entry = join(pnpm, readJson(join(pnpm, 'package.json')).bin.pnpm);
  const bin = join(runtime, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  writeFileSync(join(tools, 'pnpm.cmd'), '@echo off\r\n"%PLUGIN_NODE%" "%PLUGIN_PNPM%" %*\r\n');
  const args = [bin, 'plugin', '--profile', 'web', 'add', 'file:./' + archive, '--offline', '--ignore-scripts'];
  try {
    execFileSync(node, args, {
      cwd: archives, timeout: 90000, windowsHide: true, stdio: 'pipe',
      env: {
        ...env, PATH: tools + delimiter + (env.PATH ?? env.Path),
        PLUGIN_NODE: node, PLUGIN_PNPM: entry,
      },
    });
  } catch (error) {
    const reason = /ERR_PNPM_[A-Z_]+|ENOENT|EACCES|ERR_MODULE_NOT_FOUND/.exec(String(error.stdout) + String(error.stderr));
    throw new Error('安装离线测试插件失败，退出状态 ' + (error.status ?? error.code) + ' ' + (reason?.[0] ?? ''));
  }
  const patch = [{ id: name, config: { setting } }];
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify(patch) + '\n');
}

function installed(profile) {
  const manifest = readJson(join(profile, 'package.json'));
  assert.ok(manifest.dependencies?.[name], '插件已从用户依赖中移除');
  assert.ok(manifest.dsh?.profile?.bundles?.includes(name), '插件未启用');
  const pkg = join(profile, 'node_modules', name);
  const within = relative(realpathSync.native(profile), realpathSync.native(pkg));
  assert.ok(within && !isAbsolute(within) && within !== '..' && !within.startsWith('..' + sep),
    '测试插件必须从完整安装包解压，不能依赖外部开发目录');
  assert.equal(readJson(join(pkg, 'package.json')).version, pluginVersion);
  for (const file of ['index.mjs', 'cordis.patch.yml', 'session-check.mjs']) {
    assert.ok(readFileSync(join(pkg, file)).equals(readFileSync(join(source, file))), '已安装的插件内容发生变化');
  }
  return manifest.dependencies[name];
}

export function preparePlugin(ctx) {
  const { home, workspace, env, version, stage, state } = ctx;
  const profile = join(ctx.dataDir, 'profiles', 'web');
  if (stage === 'before') {
    assert.ok(!state.plugin && !existsSync(join(profile, 'package.json')), '插件验收需要全新的用户目录');
    const setting = randomUUID();
    install(ctx, profile, setting);
    state.plugin = { setting, spec: installed(profile) };
  } else if (stage !== 'upgrade') {
    assert.equal(installed(profile), state.plugin.spec);
  }
  const nonce = randomUUID();
  state.plugin.nonce = nonce;
  env.ACTDSH_PLUGIN_PROBE = JSON.stringify({ stage, home, workspace, version, nonce });
}

export async function checkPlugin({ home, dataDir, runtime, stage, state }) {
  const { nonce, setting, spec } = state.plugin;
  const prefix = join(home, 'plugin-' + nonce);
  const limit = Date.now() + 20000;
  while (!existsSync(prefix + '.json') && Date.now() < limit) await wait(200);
  assert.ok(existsSync(prefix + '.json'), '本轮桌面应用未加载用户插件');
  const activation = readJson(prefix + '.json');
  assert.equal(activation.name, name);
  assert.equal(activation.stage, stage);
  assert.equal(activation.setting, setting, '用户插件设置未恢复');
  assert.equal(realpathSync.native(activation.executable).toLowerCase(), realpathSync.native(join(runtime, 'node', 'node.exe')).toLowerCase());
  assert.equal(installed(join(dataDir, 'profiles', 'web')), spec);
  writeFileSync(prefix + '.ready', '', { flag: 'wx' });
  console.log(stage, name, pluginVersion, '已加载，用户设置保持一致，PID', activation.pid);
}
