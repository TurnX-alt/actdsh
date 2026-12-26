import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('在保留的用户目录中打开会话和插件管理', async ({ app, browser, screen }) => {
  const url = process.env.ACTDSH_READY_URL;
  if (!url || new URL(url).hostname !== '127.0.0.1') throw new Error('须从发行包启动');
  await app.open(url);
  await expect(browser).toHaveTitle(/DeepSeek Harness/i);
  const notice = screen.getByRole('dialog', 'Preview Notice');
  const plugins = screen.getByRole('button', 'Plugins');
  const key = screen.getByRole('button', 'Add API Key');
  const later = screen.getByRole('button', 'Configure later');
  await notice.or(key).or(later).or(plugins).first().waitFor();
  if (await notice.isVisible()) {
    await notice.getByRole('button', 'Continue').tap();
    await key.or(later).first().waitFor();
  }
  if (await key.isVisible()) {
    await key.tap();
    await later.waitFor();
  }
  if (await later.isVisible()) await later.tap();
  await plugins.tap();
  await expect(screen.getByRole('heading', 'Plugins')).toBeVisible();
  await expect(screen.getByRole('button', 'Refresh')).toBeEnabled();
});
