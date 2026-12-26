import { test } from '@e2e-dev/web';
import { describe, expect } from 'e2e';

function entryPoint() {
  const url = process.env.ACTDSH_READY_URL;
  if (!url || new URL(url).hostname !== '127.0.0.1') throw new Error('须从隔离的桌面包启动测试');
  return url;
}

describe('便携版首次启动', () => {
  test('从本机服务进入会话，未选择工作区时不能发消息', async ({ app, browser, screen }) => {
    await app.open(entryPoint());
    await expect(browser).toHaveTitle(/DeepSeek Harness/i);
    await expect(screen.getByRole('tree', 'Sessions')).toBeVisible();
    await expect(screen.getByRole('button', 'Choose workspace')).toBeVisible();
    await expect(screen.getByRole('button', 'Send message')).toBeDisabled();
  });

  test('从侧边栏打开插件管理并搜索插件', async ({ app, screen }) => {
    await app.open(entryPoint());
    const notice = screen.getByRole('dialog', 'Preview Notice');
    await notice.getByRole('button', 'Continue').tap();
    const chooseKey = screen.getByRole('button', 'Add API Key');
    const later = screen.getByRole('button', 'Configure later');
    await chooseKey.or(later).first().waitFor();
    if (await chooseKey.isVisible()) await chooseKey.tap();
    await later.tap();
    await screen.getByRole('button', 'Plugins').tap();
    const search = screen.getByRole('searchbox', 'Search plugin names');
    await search.fill('dsh');
    await expect(screen.getByRole('heading', 'Plugins')).toBeVisible();
    await expect(search).toHaveValue('dsh');
    await expect(screen.getByRole('button', 'Refresh')).toBeEnabled();
    await expect(screen.getByRole('button', 'Choose workspace')).toBeHidden();
  });
});
