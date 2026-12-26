import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { verifySession } from './session-check.mjs';

export const name = 'actdsh-migration-check';

async function afterStartup(ctx, options, signal) {
  const limit = Date.now() + 240000;
  while (Date.now() < limit) {
    if (existsSync(signal)) {
      await verifySession(ctx, options);
      return;
    }
    await wait(200);
  }
  throw new Error('未收到桌面应用就绪信号');
}

export function apply(ctx, config) {
  if (!process.env.ACTDSH_PLUGIN_PROBE) return;
  const options = JSON.parse(process.env.ACTDSH_PLUGIN_PROBE);
  const prefix = join(options.home, 'plugin-' + options.nonce);
  const activation = {
    name,
    setting: config?.setting,
    executable: process.execPath,
    pid: process.pid,
    stage: options.stage,
  };
  writeFileSync(prefix + '.json', JSON.stringify(activation), { flag: 'wx' });
  afterStartup(ctx, options, prefix + '.ready').catch(() => {
    console.error('会话验证插件未能完成检查');
  });
}
