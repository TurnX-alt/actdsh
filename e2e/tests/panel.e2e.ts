import { readFileSync } from 'node:fs';
import { test } from '@e2e-dev/web';
import { describe, expect } from 'e2e';

const snapshot = JSON.parse(readFileSync(new URL('../../panel/dist/verification.json', import.meta.url), 'utf8'));
const repo = 'https://github.com/TurnX-alt/actdsh';

describe('发行证据', () => {
  test('区分社区稳定推荐和上游发布状态，按平台核对下载地址与摘要', async ({ app, screen, browser }) => {
    await app.open();
    await browser.setViewport({ width: 375, height: 812 });
    const section = screen.getByRole('region', '社区稳定版');
    const { community } = snapshot;
    if (!community) {
      await expect(section.getByText(community === null ? '暂无社区稳定版' : '暂时无法核实社区稳定版')).toBeVisible();
      await expect(section.getByRole('link', /./)).toHaveCount(0);
      return;
    }
    const { tag, prerelease, runId } = community;
    await expect(section.getByRole('link', tag)).toHaveAttribute('href', repo + '/releases/tag/' + tag);
    await expect(section.getByText(prerelease ? '上游预发布版' : '上游正式版')).toBeVisible();
    await expect(section.getByRole('link', '查看验收记录')).toHaveAttribute('href', repo + '/actions/runs/' + runId);
    const version = tag.slice(5);
    const base = repo + '/releases/download/' + tag + '/actdsh-';
    await expect(section.getByRole('link', 'Windows x64 ZIP')).toHaveAttribute('href', base + 'win-x64-' + version + '.zip');
    await expect(section.getByRole('link', 'Linux x64 tar.gz')).toHaveAttribute('href', base + 'linux-x64-' + version + '.tar.gz');
    await section.getByText('核对 SHA-256').tap();
    for (const file of [community.windows, community.linux]) {
      await expect(section.getByText(file.digest.slice(7))).toBeVisible();
    }
    expect(await browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test('查看本轮任务和上次可下载版本的独立来源', async ({ app, screen }) => {
    await app.open();
    const release = screen.getByRole('region', '桌面版发布');
    const { latest, published } = snapshot;
    await expect(screen.getByText('actdsh 校验面板')).toBeVisible();
    await expect(screen.getByRole('link', '快照 JSON')).toHaveAttribute('href', '/actdsh/verification.json');
    if (latest) {
      await expect(release.getByRole('link', new RegExp('run ' + latest.id))).toHaveAttribute('href', repo + '/actions/runs/' + latest.id);
      if (latest.conclusion === 'failure') await expect(release.getByText(/失败/).first()).toBeVisible();
      if (latest.release === 'skipped') await expect(release.getByText('本轮已发布')).toBeHidden();
    }
    if (!published) {
      await expect(release.getByText('未取得发行记录')).toBeVisible();
      return;
    }
    await expect(release.getByRole('link', published.tag)).toHaveAttribute('href', repo + '/releases/tag/' + published.tag);
    for (const pkg of published.packages) {
      const base = repo + '/releases/download/' + published.tag + '/';
      await expect(release.getByRole('link', pkg.file)).toHaveAttribute('href', base + pkg.file);
      if (pkg.manifest) {
        const label = pkg.platform === 'windows' ? 'Windows x64 清单' : 'Linux x64 清单';
        await expect(screen.getByRole('link', label)).toHaveAttribute('href', base + pkg.manifest.name);
      }
    }
  });

  test('在窄屏上筛选通道并核实门禁属于哪次发布', async ({ app, screen, browser }) => {
    await app.open();
    await browser.setViewport({ width: 375, height: 812 });
    const list = screen.getByRole('region', '官方通道');
    for (const name of ['落后', '当前', '全部']) {
      await list.getByRole('tab', name).tap();
      await list.getByRole('tab', { name, selected: true }).waitFor();
    }
    const gate = screen.getByRole('region', 'sha512 门禁');
    const run = snapshot.published?.run;
    const fits = await browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    await expect(list.getByText('Windows x64')).toBeVisible();
    expect(fits).toBe(true);
    if (run?.official) {
      await expect(gate.getByRole('link', '查看校验运行')).toHaveAttribute('href', repo + '/actions/runs/' + run.id);
      await expect(gate.getByText(run.official.version)).toBeVisible();
      await expect(gate.getByText(run.official.prefix + '…')).toBeVisible();
    }
  });

  test('窄屏移开焦点后仍能从下划线识别选中的通道', async ({ app, screen, browser }) => {
    await app.open();
    await browser.setViewport({ width: 375, height: 812 });
    await screen.getByRole('tab', '落后').tap();
    await screen.getByRole('heading', '官方分发通道').tap();
    const marked = await browser.evaluate(async () => {
      const tabs = Array.from(document.querySelectorAll('[role=tab]'));
      await Promise.all(tabs.flatMap(tab => tab.getAnimations({ subtree: true }).map(a => a.finished)));
      return tabs.filter(tab => {
        const line = getComputedStyle(tab, '::after');
        return Number(line.opacity) === 1 && parseFloat(line.height) > 0 && parseFloat(line.width) > 0;
      }).map(tab => tab.textContent?.trim());
    });
    expect(marked).toEqual(['落后']);
  });

  for (const filter of ['当前', '落后', '全部']) {
    test('按版本差距筛选' + filter + '通道', async ({ app, screen }) => {
      await app.open();
      const list = screen.getByRole('region', '官方通道');
      if (filter === '全部') await list.getByRole('tab', '落后').tap();
      await list.getByRole('tab', filter).tap();
      const readings = snapshot.probes[0]?.targets;
      let visible = 0;
      for (const [key, label] of Object.entries({ 'win-x64': 'Windows x64', 'mac-arm64': 'macOS arm64', 'mac-x64': 'macOS x64' })) {
        const lag = readings?.[key]?.lag;
        if (filter === '全部' || (filter === '当前' ? lag === 0 : lag > 0)) {
          visible++;
          await expect(list.getByText(label)).toBeVisible();
        } else {
          await expect(list.getByText(label)).toBeHidden();
        }
      }
      await expect(list.getByText('该类别下暂无通道')).toHaveCount(visible === 0 ? 1 : 0);
    });
  }
});
