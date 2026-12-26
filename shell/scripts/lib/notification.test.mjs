import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { deliver } from './feishu-delivery.mjs';
import { runEvents } from './run-events.mjs';
import { verifyPublication } from './release-assets.mjs';

const exec = promisify(execFile);
const workflow = '桌面版发布';
const sig = workflow + ' :: 构建并验证 windows-x64 :: 内嵌官方 Node 运行时';
const source = (id, conclusion) => ({
  id, name: workflow, event: 'schedule', head_branch: 'main', conclusion,
  html_url: 'https://github.com/x/y/actions/runs/' + id, run_attempt: 1,
});
const failure = (id) => runEvents(source(id, 'failure'), [{
  name: 'build / 构建并验证 windows-x64', conclusion: 'failure',
  steps: [{ name: '内嵌官方 Node 运行时', conclusion: 'failure' }],
}])[0];
const poll = (id) => runEvents(source(id, 'success'), [{ name: '聚合发布 ', conclusion: 'skipped' }])[0];
const published = (id) => runEvents(source(id, 'success'), [{
  name: '聚合发布 dsh-v0.4.0-alpha.2', conclusion: 'success',
  steps: [{ name: '创建 release 并一次性挂齐全部产物', conclusion: 'success' }],
}])[0];

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'actdsh-alert-'));
  const state = join(dir, 'state.json');
  const events = join(dir, 'events.json');
  const received = [];
  const replies = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push(JSON.parse(Buffer.concat(chunks)));
    const [http, body] = replies.shift() ?? [200, { code: 0 }];
    res.writeHead(http, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const env = {
    ...process.env, GITHUB_REPOSITORY: 'x/y', GITHUB_STEP_SUMMARY: join(dir, 'summary'),
    DSH_TRIAGE_SEND: '1', DSH_TRIAGE_ISSUES: '0', FEISHU_ALERT_DISABLE: '0', GH_TOKEN: '',
    FEISHU_WEBHOOK_URL: 'http://127.0.0.1:' + server.address().port + '/hook',
  };
  async function run(input, code = 0) {
    writeFileSync(events, JSON.stringify(Array.isArray(input) ? input : [input]));
    const result = await exec(process.execPath, [
      join(import.meta.dirname, '..', 'notify-triage.mjs'), existsSync(state) ? state : '-', events, state,
    ], { env, timeout: 15000 }).catch((error) => error);
    assert.equal(result.code ?? 0, code, result.stderr || result.stdout);
    assert.ok(!result.stdout.includes(env.FEISHU_WEBHOOK_URL));
    return JSON.parse(readFileSync(state, 'utf8'));
  }
  return { received, replies, env, run, seed: (value) => writeFileSync(state, JSON.stringify(value)) };
}

test('飞书 HTTP 和业务码必须同时成功，异常响应不得冒充成功', async (t) => {
  const { env, received, replies } = await setup(t);
  const card = { msg_type: 'interactive' };
  for (const [http, body, outcome] of [
    [200, { code: 0, StatusCode: 0 }, 'accepted'], [200, { StatusCode: 0 }, 'accepted'],
    [503, { code: 0 }, 'rejected'], [200, { code: 19021 }, 'rejected'],
    [200, { code: 0, StatusCode: 19021 }, 'rejected'], [200, 'not json', 'unknown'],
    [200, {}, 'unknown'], [200, { code: '0' }, 'unknown'], [200, null, 'unknown'],
  ]) {
    replies.push([http, body]);
    assert.equal((await deliver(card, env)).status, outcome);
  }
  const count = received.length;
  assert.equal((await deliver(card, {})).status, 'unconfigured');
  assert.equal((await deliver(card, { ...env, FEISHU_ALERT_DISABLE: '1' })).status, 'disabled');
  assert.equal((await deliver({ leak: env.FEISHU_WEBHOOK_URL }, env)).status, 'blocked');
  assert.equal(received.length, count);
});

test('失败未被接受时重放补发，成功回执去重，空跑或取消不能误报恢复', async (t) => {
  const { run, replies, received } = await setup(t);
  replies.push([200, { code: 19021 }]);
  const first = await run(failure(41), 1);
  assert.equal(first.signatures[sig].lastNotifiedAt, null);
  assert.ok(first.pending[sig]);
  const retry = await run(failure(41));
  assert.ok(retry.signatures[sig].lastNotifiedAt);
  assert.equal(retry.signatures[sig].streak, 1);
  await run(failure(41));
  await run(failure(42));
  await run(poll(43));
  const cancelled = await run({ ...poll(44), conclusion: 'cancelled' });
  assert.equal(cancelled.signatures[sig].streak, 2);
  assert.equal(received.length, 2);
  const result = await run(published(45));
  assert.equal(result.signatures[sig].streak, 0);
  assert.equal(received.length, 3);
  assert.match(JSON.stringify(received.at(-1)), /已恢复/);
  assert.match(JSON.stringify(received.at(-1)), /dsh-v0\.4\.0-alpha\.2 已发布/);
  await run(published(45));
  await run(failure(41));
  assert.equal(received.length, 3);
});

test('已有问题在第七天发送仍未恢复提醒，不重复开票或每天重复发卡', async (t) => {
  const { seed, run, received } = await setup(t);
  seed({ schemaVersion: 1, signatures: { [sig]: {
    streak: 15, lastRunId: '50', issueNumber: 56, lastNotifiedAt: '2026-12-13T18:06:15Z',
  } } });
  await run({ ...failure(51), observedAt: '2026-12-20T18:06:14Z' });
  assert.equal(received.length, 0);
  const reminded = await run({ ...failure(52), observedAt: '2026-12-20T18:06:15Z' });
  assert.equal(reminded.signatures[sig].issueNumber, 56);
  assert.match(JSON.stringify(received[0]), /仍未恢复/);
  assert.match(JSON.stringify(received[0]), /issues\/56/);
  await run({ ...failure(53), observedAt: reminded.signatures[sig].lastNotifiedAt });
  assert.equal(received.length, 1);
});

test('跨轮等待从零计时，超时卡片遭拒后继续重试，成功后只发一次', async (t) => {
  const { run, received, replies } = await setup(t);
  const wait = (id, hours) => ({ ...poll(id), waiting: { tag: '1.2.3', missingCount: 1,
    missing: ['pkg'], checkedAt: new Date(hours * 3600000).toISOString() } });
  const start = await run(wait(61, 0));
  await run(wait(62, 11));
  assert.equal(received.length, 0);
  replies.push([500, { code: 0 }]);
  const failed = await run(wait(63, 12), 1);
  assert.equal(failed.waiting.notifiedAt, null);
  assert.equal(failed.waiting.firstSeenAt, start.waiting.firstSeenAt);
  const accepted = await run(wait(64, 20));
  assert.ok(accepted.waiting.notifiedAt);
  assert.match(JSON.stringify(received.at(-1)), /20\.0 小时/);
  await run(wait(65, 44));
  assert.equal(received.length, 2);
  assert.equal((await run({ ...poll(66), waiting: null })).waiting, undefined);
});

test('通道变化与探针恢复可独立投递，部分失败只补发未确认的一张', async (t) => {
  const { run, received, replies } = await setup(t);
  const probe = (id, version) => ({ ...poll(id), idle: false, workflow: '通道探针',
    snapshot: { targets: { win: { version } } } });
  await run(probe(71, '1.0.0'));
  assert.equal(received.length, 0);
  await run({ ...failure(72), workflow: '通道探针' });
  replies.push([200, { code: 1 }], [200, { code: 0 }]);
  const partial = await run(probe(73, '1.0.1'), 1);
  assert.equal(Object.keys(partial.pending).length, 1);
  assert.match(JSON.stringify(received[2]), /已恢复/);
  await run(probe(74, '1.0.1'));
  assert.deepEqual(received[3], received[1]);
  await run(probe(75, '1.0.1'));
  assert.equal(received.length, 4);
});

test('阻止把不完整、摘要错误、草稿、仅构建的版本报告为已发布', () => {
  const tag = 'dsh-v1.0.0';
  const digest = 'sha256:' + 'a'.repeat(64);
  const release = { tag_name: tag, draft: false, published_at: '2026-01-10T00:00:00Z',
    assets: ['actdsh-win-x64-1.0.0.zip', 'actdsh-linux-x64-1.0.0.tar.gz', 'upstream-versions-windows-x64.json',
      'upstream-versions-linux-x64.json'].map((name) => ({ name, state: 'uploaded', size: 1000, digest })) };
  verifyPublication(release, tag);
  assert.throws(() => verifyPublication({ ...release, draft: true }, tag));
  assert.throws(() => verifyPublication({ ...release, assets: release.assets.slice(0, 3) }, tag));
  assert.throws(() => verifyPublication(release, tag, { [release.assets[0].name]: 'sha256:' + 'b'.repeat(64) }));
  assert.throws(() => runEvents(source(80, 'success'), [{ name: '聚合发布 ' + tag, conclusion: 'success' }]));
  assert.ok(poll(80).idle);
});
