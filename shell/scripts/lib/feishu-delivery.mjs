import { appendFileSync } from 'node:fs';

import { assertNoSecrets } from './feishu-card.mjs';

export async function deliver(card, env = process.env) {
  const webhook = env.FEISHU_WEBHOOK_URL;
  if (env.FEISHU_ALERT_DISABLE === '1') return { status: 'disabled' };
  if (!webhook) return { status: 'unconfigured' };
  try {
    assertNoSecrets(card, [webhook, env.GH_TOKEN, env.GITHUB_TOKEN]);
  } catch {
    return { status: 'blocked' };
  }
  let response;
  try {
    response = await fetch(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(card),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return { status: 'unknown' };
  }
  const http = response.status;
  let body;
  try {
    body = await response.json();
  } catch {
    return { status: response.ok ? 'unknown' : 'rejected', http };
  }
  const codes = [body?.code, body?.StatusCode].filter((v) => v !== undefined);
  if (!response.ok || codes.some((v) => Number.isInteger(v) && v !== 0)) {
    return { status: 'rejected', http, code: codes.find((v) => Number.isInteger(v) && v !== 0) };
  }
  if (!codes.length || codes.some((v) => v !== 0)) return { status: 'unknown', http };
  return { status: 'accepted', http, code: 0 };
}

export function reportDelivery(kind, result) {
  const status = {
    accepted: '飞书接口已接受',
    disabled: '演练，未发送',
    unconfigured: '缺少飞书配置，未发送',
    blocked: '内容安全检查未通过，未发送',
    rejected: '飞书接口拒绝',
    unknown: '未收到有效回执，送达状态未知',
  }[result.status];
  const message = [kind, status, result.http && 'HTTP ' + result.http,
    result.code != null && 'code=' + result.code].filter(Boolean).join(' · ');
  console.log((result.status === 'accepted' || result.status === 'disabled' ? '' : '::error::') + message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '- ' + message + '\n');
}
