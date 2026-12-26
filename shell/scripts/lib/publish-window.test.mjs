// #41：持续等待的跨 run 计数。这里钉住的是三件事——
// 计时用时间戳而不是轮次（cron 实测晚 4–9 小时）、同一窗口只报一次、窗口重开的条件。
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildWaitingCard } from './feishu-card.mjs';
import {
  advanceWindowState,
  DEFAULT_ALERT_AFTER_HOURS,
  markNotified,
  shouldAlertWaiting,
  waitingHours,
} from './publish-window.mjs';


const HOUR = '1970-01-01T00:00:00.000Z';
const at = (hours) => new Date(hours * 3600 * 1000).toISOString();
const reading = (tag, hours, missing = ['@deepseek-ai/dsh-plugin-pstack']) => ({
  schemaVersion: 1,
  tag,
  missingCount: missing.length,
  missing,
  checkedAt: at(hours),
});

test('首次等待：窗口从今天算起，且没报过', () => {
  const s = advanceWindowState(null, reading('0.2.0-rc.3', 0));
  assert.equal(s.firstSeenAt, HOUR);
  assert.equal(s.notifiedAt, null);
  assert.equal(s.restartedBecause, 'no-prev');
});

test('同一 tag 的下一轮继承 firstSeenAt，等待时长才累得起来', () => {
  const first = advanceWindowState(null, reading('0.2.0-rc.3', 0));
  const second = advanceWindowState(first, reading('0.2.0-rc.3', 5));
  assert.equal(second.firstSeenAt, first.firstSeenAt);
  assert.equal(second.lastSeenAt, at(5));
  assert.equal(waitingHours(second, at(5)), 5);
});

test('cron 晚 9 小时也照样累加——判定不数轮次，只看时间戳', () => {
  const first = advanceWindowState(null, reading('0.2.0-rc.3', 0));
  // 一天后才跑第二轮（日粒度 cron + 4–9 小时延迟的实测形态）
  const next = advanceWindowState(first, reading('0.2.0-rc.3', 33));
  assert.equal(next.firstSeenAt, first.firstSeenAt);
  assert.ok(shouldAlertWaiting(next, at(33)));
});

test('换 tag 就是新窗口，旧窗口的计时不能带过去', () => {
  const old = advanceWindowState(null, reading('0.2.0-rc.2', 0));
  const alerted = markNotified(old, at(13));
  const fresh = advanceWindowState(alerted, reading('0.2.0-rc.3', 100));
  assert.equal(fresh.tag, '0.2.0-rc.3');
  assert.equal(fresh.firstSeenAt, at(100));
  assert.equal(fresh.notifiedAt, null);
  assert.equal(fresh.restartedBecause, 'tag-changed');
});

test('同 tag 但链条老于 72 小时：窗口早已关上，重开而不是继续累加', () => {
  const old = advanceWindowState(null, reading('0.2.0-rc.2', 0));
  const reopened = advanceWindowState(old, reading('0.2.0-rc.2', 80), { staleAfterHours: 72 });
  assert.equal(reopened.restartedBecause, 'stale');
  assert.equal(reopened.firstSeenAt, at(80));
});

test('阈值边界：11.99 小时不发，12 小时发，报过之后永不重复', () => {
  const s = advanceWindowState(null, reading('0.2.0-rc.3', 0));
  assert.equal(shouldAlertWaiting(s, at(11.99), DEFAULT_ALERT_AFTER_HOURS), false);
  assert.equal(shouldAlertWaiting(s, at(12), DEFAULT_ALERT_AFTER_HOURS), true);
  assert.equal(shouldAlertWaiting(markNotified(s, at(12)), at(90), DEFAULT_ALERT_AFTER_HOURS), false);
});

test('checkedAt 不可解析时抛错，不当成 0 小时', () => {
  assert.throws(() => advanceWindowState(null, { tag: 'x', missingCount: 1, checkedAt: 'not-a-date' }), /checkedAt/);
  assert.ok(Number.isNaN(waitingHours({ firstSeenAt: 'bad' }, HOUR)));
});

test('等待卡片是黄的、只带 open_url、并把缺失包列进折叠区', () => {
  const state = advanceWindowState(null, reading('0.2.0-rc.3', 0, ['a', 'b', 'c']));
  const card = buildWaitingCard(state, { repo: 'x/y', hours: 13.5, thresholdHours: 12, runUrl: 'https://github.com/x/y/actions/runs/1' });
  assert.equal(card.card.header.template, 'yellow');
  const text = JSON.stringify(card);
  assert.equal(text.includes('callback'), false);
  assert.equal(text.includes('"form"'), false);
  assert.match(card.card.header.title.content, /还没发齐 0\.2\.0-rc\.3/);
  const panel = card.card.body.elements.find((e) => e.tag === 'collapsible_panel');
  assert.equal(panel.elements[0].content.includes('- a'), true);
});

test('持续多天观测同一窗口，不能每隔 72 小时重新发卡', () => {
  let state = advanceWindowState(null, reading('0.2.0-rc.2', 0));
  state = markNotified(state, at(12));
  for (const hours of [24, 48, 72, 96, 120]) state = advanceWindowState(state, reading('0.2.0-rc.2', hours));
  assert.equal(state.firstSeenAt, HOUR);
  assert.equal(state.notifiedAt, at(12));
  assert.equal(shouldAlertWaiting(state, at(120)), false);
});
