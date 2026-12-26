import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { findCommunity } from '../../shell/scripts/lib/community.mjs';
import { compareVersions } from '../../shell/scripts/lib/version-line.mjs';

const exec = promisify(execFile);

async function choose(dir: string, kind: 'menu' | 'button', text: string, expected: string) {
  console.log(kind, text, expected);
  if (process.env.ACTDSH_MENU_RUNNER !== 'github-hosted') return;
  const { stdout } = await exec('pwsh.exe', [
    '-NoProfile', '-NonInteractive', '-File', 'hosted-menu.ps1', '-Executable', join(dir, 'actdsh.exe'),
    '-Kind', kind, '-Label', text, '-Expected', expected,
  ], { windowsHide: true, timeout: 90000 }).catch(error => {
    if (error.stdout) console.log(error.stdout);
    throw error;
  });
  if (stdout.trim()) console.log(stdout.trim());
}

async function observe(dir: string, action: 'window' | 'dialog' | 'closed' | 'stop', seconds = 300) {
  const { stdout } = await exec('pwsh.exe', [
    '-NoProfile', '-NonInteractive', '-File', 'windows-menu.ps1',
    '-Executable', join(dir, 'actdsh.exe'), '-Action', action, '-TimeoutSeconds', String(process.env.GITHUB_ACTIONS && seconds === 300 ? 90 : seconds),
  ], { windowsHide: true, timeout: (seconds + 20) * 1000 });
  if (action === 'closed' || action === 'stop') return;
  const window = JSON.parse(stdout);
  console.log(window.title, window.version, action, 'PID', window.pid);
  return window;
}

function installed(dir: string) {
  const path = join(dir, 'resources/dsh/runtime/node_modules/@deepseek-ai/dsh/package.json');
  return JSON.parse(readFileSync(path, 'utf8')).version;
}

test('取消预发布更新后再安装，从新版回滚并保留用户资料', { timeout: 6000000 }, async ({ app, screen, request, browser }) => {
  const home = process.env.ACTDSH_UPGRADE_HOME;
  const old = process.env.ACTDSH_UPGRADE_SOURCE;
  if (!home || !old || !process.env.ACTDSH_READY_URL || process.platform !== 'win32') throw new Error('需要隔离的 Windows 便携版');
  const before = installed(old);
  const releases = await (await request.get('https://api.github.com/repos/TurnX-alt/actdsh/releases?per_page=100')).json();
  const release = releases.find((entry: { tag_name: string; draft: boolean }) => !entry.draft && entry.tag_name.startsWith('dsh-v'));
  const after = release.tag_name.slice(5);
  if (process.env.ACTDSH_CANDIDATE && process.env.ACTDSH_CANDIDATE !== after) throw new Error('候选发行版本已经改变');
  const stable = await findCommunity(async (page: number) => page === 1 ? releases :
    (await request.get('https://api.github.com/repos/TurnX-alt/actdsh/releases?per_page=100&page=' + page)).json());
  if (!/^\d+\.\d+\.\d+(-[A-Za-z0-9.-]+)?$/.test(after) || after === before) throw new Error('需要一个不同的目标版本');
  const next = join(dirname(old), 'actdsh-' + after);
  if (existsSync(next)) throw new Error('升级目标路径必须为空');
  const profile = join(home, '.dsh');
  const skillDir = join(profile, 'skills', 'upgrade-check');
  mkdirSync(skillDir, { recursive: true });
  const skill = join(skillDir, 'SKILL.md');
  const content = '---\nname: upgrade-check\ndescription: Check portable version persistence\n---\n';
  writeFileSync(skill, content, { flag: 'wx' });
  const identity = join(profile, '.anonymous-user-id');
  const initialId = readFileSync(identity);
  const stored = () => readFileSync(skill, 'utf8') === content && readFileSync(identity).equals(initialId);
  try {
    await app.open(process.env.ACTDSH_READY_URL);
    await screen.getByRole('dialog', 'Preview Notice').getByRole('button', 'Continue').tap();
    const key = screen.getByRole('button', 'Add API Key');
    const later = screen.getByRole('button', 'Configure later');
    await key.or(later).first().waitFor();
    if (await key.isVisible()) await key.tap();
    await later.tap();
    await screen.getByRole('button', 'Plugins').tap();
    await screen.getByRole('searchbox', 'Search plugin names').fill('dsh');
    const initial = await observe(old, 'window');
    const [session] = browser.tabs();
    await browser.newTab();
    await session.close();
    await test.step('检查独立社区推荐及上游状态，关闭后保留原版', async () => {
      await choose(old, 'menu', '检查社区稳定版更新…', before);
      await observe(old, 'dialog');
      if (stable && compareVersions(stable.tag.slice(5), before) > 0) {
        const origin = stable.prerelease ? '上游预发布版' : '上游正式版';
        await choose(old, 'button', '取消', '下载社区稳定版 ' + stable.tag.slice(5) + '（' + origin + '）');
      } else {
        await choose(old, 'button', '关闭', stable ? '没有更新的社区稳定版' : '暂无社区稳定版');
      }
      expect((await observe(old, 'window')).pid).toBe(initial.pid);
      expect(!existsSync(next) && stored()).toBe(true);
    });
    const cancelled = await test.step('打开版本菜单，检查含预发布版的更新，先取消', async () => {
      await choose(old, 'menu', '检查更新（含预发布版）…', before);
      const prompt = await observe(old, 'dialog');
      await choose(old, 'button', '取消', after);
      const still = await observe(old, 'window');
      return prompt.pid === initial.pid && still.pid === initial.pid && !existsSync(next) && stored();
    });
    const upgraded = await test.step('再次检查更新，下载并校验，重启并切换', async () => {
      await choose(old, 'menu', '检查更新（含预发布版）…', before);
      await observe(old, 'dialog');
      await choose(old, 'button', '下载并校验', after);
      await observe(old, 'window');
      await observe(old, 'dialog', 4250);
      await choose(old, 'button', '重启并切换', '已准备好 ' + after);
      await observe(old, 'closed');
      return observe(next, 'window');
    });
    const during = stored();
    const restored = await test.step('在新版菜单中回滚到上一个便携版', async () => {
      await choose(next, 'menu', '回滚到上一版…', after);
      await observe(next, 'dialog');
      await choose(next, 'button', '重启并切换', '回滚到上一个便携版');
      await observe(next, 'closed');
      return observe(old, 'window');
    });
    expect(cancelled).toBe(true);
    expect(initial.version).toBe(before);
    expect(upgraded.version).toBe(after);
    expect(restored.version).toBe(before);
    expect(new Set([initial.pid, upgraded.pid, restored.pid]).size).toBe(3);
    expect(installed(next)).toBe(after);
    expect(installed(old)).toBe(before);
    expect(initialId.length).toBeGreaterThan(0);
    expect(during && stored()).toBe(true);
  } finally {
    await observe(next, 'stop');
    await observe(old, 'stop');
  }
});
