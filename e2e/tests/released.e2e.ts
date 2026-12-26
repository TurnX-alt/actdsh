import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { compareVersions } from '../../shell/scripts/lib/version-line.mjs';

test('在保留的用户目录中打开会话和插件管理', async ({ app, browser, screen }) => {
  const url = process.env.ACTDSH_READY_URL;
  if (!url || new URL(url).hostname !== '127.0.0.1') throw new Error('须从发行包启动');
  const title = process.env.ACTDSH_SESSION_TITLE;
  const message = process.env.ACTDSH_SESSION_MESSAGE;
  const version = process.env.ACTDSH_SOURCE_VERSION;
  if (!title || !version || !message) throw new Error('缺少迁移预期');
  await app.open(url);
  await expect(browser).toHaveTitle(/DeepSeek Harness/i);
  const session = screen.getByText(title).first();
  const notice = screen.getByRole('dialog', /Internal Testing Notice|Preview Notice/);
  const search = screen.getByRole('button', 'Search sessions');
  const plugins = screen.getByRole('button', 'Plugins');
  const key = screen.getByRole('button', 'Add API Key');
  const later = screen.getByRole('button', 'Configure later');
  await notice.or(key).or(later).or(plugins).or(search).or(session).first().waitFor();
  if (await notice.isVisible()) {
    await notice.getByRole('button', 'Continue').tap();
    await key.or(later).first().waitFor();
  }
  if (await key.isVisible()) {
    await key.tap();
    await later.waitFor();
  }
  if (await later.isVisible()) await later.tap();
  await search.tap();
  await screen.getByPlaceholder(/^Search session/).fill(title);
  await screen.getByRole('tree', 'Search results').getByText(title).first().tap();
  await expect(screen.getByText(message).first()).toBeVisible();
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
