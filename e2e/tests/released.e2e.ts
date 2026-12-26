import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { compareVersions } from '../../shell/scripts/lib/version-line.mjs';

test('在保留的用户目录中打开会话和插件管理', async ({ app, browser, screen }) => {
  const url = process.env.ACTDSH_READY_URL;
  if (!url || new URL(url).hostname !== '127.0.0.1') throw new Error('须从发行包启动');
  const title = process.env.ACTDSH_SESSION_TITLE;
  const message = process.env.ACTDSH_SESSION_MESSAGE;
  const additional = process.env.ACTDSH_ADDED_MESSAGE;
  const version = process.env.ACTDSH_SOURCE_VERSION;
  if (!title || !version || !message || !additional) throw new Error('缺少迁移预期');
  await app.open(url);
  await expect(browser).toHaveTitle(/DeepSeek Harness/i);
  const notice = screen.getByRole('dialog', /Internal Testing Notice|Preview Notice/);
  const search = screen.getByRole('button', 'Search sessions');
  const plugins = screen.getByRole('button', 'Plugins');
  const key = screen.getByRole('button', 'Add API Key');
  const later = screen.getByRole('button', 'Configure later');
  const firstStart = process.env.ACTDSH_MIGRATION_STAGE === 'before';
  if (firstStart) await notice.waitFor();
  else {
    await notice.or(key).or(later).or(search).first().waitFor();
    await browser.evaluate(async () => {
      const end = performance.now() + 4000;
      while (!document.querySelector('dialog[open], [aria-modal=true]') && performance.now() < end) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    });
  }
  if (await notice.isVisible()) {
    await notice.getByRole('button', 'Continue').tap();
    await key.or(later).first().waitFor();
  }
  if (await key.isVisible()) {
    await key.tap();
    await later.waitFor();
  }
  if (await later.isVisible()) {
    await later.tap();
    await expect(later).toBeHidden();
  }
  console.log('完成启动引导', version, '当前弹窗数量', await browser.evaluate(() =>
    document.querySelectorAll('dialog[open], [aria-modal=true]').length));
  if (compareVersions(version, '0.2.0-rc.2') < 0) {
    await search.tap();
    await screen.getByPlaceholder(/^Search session/).fill(title);
    await screen.getByRole('tree', 'Search results').getByText(title).first().tap();
  } else {
    const group = screen.getByRole('treeitem', /Release project/).first();
    const session = screen.getByRole('treeitem', new RegExp(title)).first();
    await group.or(session).first().waitFor();
    if (!await session.isVisible()) await group.tap();
    await session.tap();
  }
  await expect(screen.getByText(message).first()).toBeVisible();
  if (['upgrade', 'resume'].includes(process.env.ACTDSH_MIGRATION_STAGE ?? '')) {
    await expect(screen.getByText(additional).first()).toBeVisible();
  } else {
    await expect(screen.getByText(additional)).toHaveCount(0);
  }
  console.log('已从工作区打开原会话并核对原消息', version);
  if (compareVersions(version, '0.1.6-alpha.2') < 0) return;
  await plugins.tap();
  await expect(screen.getByRole('heading', 'Plugins')).toBeVisible();
  await expect(screen.getByRole('button', 'Refresh')).toBeEnabled();
  if (process.env.ACTDSH_MIGRATION_STAGE === 'upgrade') {
    await screen.getByRole('searchbox', 'Search plugin names').fill('actdsh-migration-check');
    await expect(screen.getByText('actdsh-migration-check').first()).toBeVisible();
  }
});
