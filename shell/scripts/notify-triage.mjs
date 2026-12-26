import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { advanceTriageState, decideForFailure, describeFailure, markIssue, markNotified, signatureOf } from './lib/failure-triage.mjs';
import { buildChannelChangeCard, buildFailureCard, buildSuccessCard, buildWaitingCard, diffSnapshots } from './lib/feishu-card.mjs';
import { deliver, reportDelivery } from './lib/feishu-delivery.mjs';
import { advanceWindowState, markNotified as markWaiting, shouldAlertWaiting, waitingHours } from './lib/publish-window.mjs';

const [previous, eventsPath, output, preview] = process.argv.slice(2);
const repo = process.env.GITHUB_REPOSITORY;
const live = process.env.DSH_TRIAGE_SEND === '1' && process.env.FEISHU_ALERT_DISABLE !== '1';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const events = read(eventsPath);
const [run] = events;
const now = run.observedAt ?? new Date().toISOString();
let state = previous === '-' ? {} : read(previous);
if (!repo || (previous !== '-' && (![1, 2].includes(state.schemaVersion) || !state.signatures))) {
  throw new Error('缺少仓库或分诊记录不完整');
}
state.pending ??= {};
state.lastRuns ??= {};

function save() {
  writeFileSync(output + '.tmp', JSON.stringify(state, null, 1) + '\n');
  renameSync(output + '.tmp', output);
}

function issueFor(event, signature, streak) {
  const title = signature + ' 连续 ' + streak + ' 次失败';
  const gh = (...args) => execFileSync('gh', ['issue', ...args, '--repo', repo], { encoding: 'utf8', timeout: 30000 });
  const open = JSON.parse(gh('list', '--state', 'open', '--search', 'in:title "' + signature + '"', '--json', 'number,title,author'));
  const existing = open.find((issue) => issue.title.startsWith(signature + ' 连续 ') && issue.author.login === 'app/github-actions');
  if (existing) return existing.number;
  const body = [event.excerpt, describeFailure(state, signature), '最近一次运行 ' + event.runUrl].join('\n\n');
  const number = Number(gh('create', '--title', title, '--body', body).trim().split('/').at(-1));
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('创建问题后未取得编号');
  return number;
}

function schedule(key, kind, card, signature) {
  state.pending[key] = { kind, card, signature, runId: run.runId };
}

function failure(event) {
  const signature = signatureOf(event);
  const { action, streak } = decideForFailure(state, signature);
  if (action === 'silence') {
    console.log('重复失败，已去重 · ' + signature + ' · ' + streak);
    return;
  }
  if (action === 'escalate') {
    if (!live || process.env.DSH_TRIAGE_ISSUES !== '1') {
      console.log('未启用建票，保留待升级状态');
      return;
    }
    state = markIssue(state, signature, issueFor(event, signature, streak));
  }
  const issue = state.signatures[signature].issueNumber;
  const label = { notify: '首次失败', escalate: '连续失败，已登记', remind: '仍未恢复' }[action];
  const excerpt = [event.excerpt, describeFailure(state, signature), issue && '跟踪问题 #' + issue].filter(Boolean).join('\n\n');
  const card = buildFailureCard({ ...event, label, excerpt, issueUrl: issue && 'https://github.com/' + repo + '/issues/' + issue }, { repo });
  schedule(signature, label, card, signature);
}

function observeWaiting(current) {
  if (!current) {
    delete state.waiting;
    delete state.pending.waiting;
    return;
  }
  const window = advanceWindowState(state.waiting, current);
  state.waiting = window;
  if (window.restartedBecause) delete state.pending.waiting;
  if (shouldAlertWaiting(window, current.checkedAt)) {
    schedule('waiting', '等待超时', buildWaitingCard(window, {
      repo, hours: waitingHours(window, current.checkedAt), runUrl: run.runUrl,
    }));
  }
}

function observeChannels(snapshot) {
  const changes = diffSnapshots(state.channel ?? run.baseline, snapshot);
  const card = buildChannelChangeCard(changes, { repo, observedAt: snapshot.observedAt, current: snapshot, runUrl: run.runUrl });
  if (card) schedule('channel:' + run.runId, '通道变化', card);
  state.channel = snapshot;
}

const last = state.lastRuns[run.workflow];
const replay = last && (Number(run.runId) < Number(last.runId)
  || (run.runId === last.runId && (run.attempt ?? 1) <= last.attempt));
if (!replay) {
  const outstanding = Object.entries(state.signatures ?? {}).filter(([sig, entry]) =>
    sig.startsWith(run.workflow + ' :: ') && entry.streak > 0);
  state = advanceTriageState(state, events, { nowIso: now });
  if (run.waiting !== undefined) observeWaiting(run.waiting);
  if (run.snapshot) observeChannels(run.snapshot);
  if (run.conclusion === 'failure') {
    delete state.pending['recovery:' + run.workflow];
    for (const event of events) failure(event);
  } else if (run.conclusion === 'success' && !run.idle) {
    for (const [sig] of outstanding) delete state.pending[sig];
    if (run.publishedTag || outstanding.length) {
      const recovered = outstanding.map(([sig, entry]) => sig.split(' :: ').slice(1).join(' · ')
        + '（此前连续失败 ' + entry.streak + ' 次' + (entry.issueNumber ? '，#' + entry.issueNumber : '') + '）');
      const key = run.publishedTag ? 'release:' + run.publishedTag : 'recovery:' + run.workflow;
      schedule(key, run.publishedTag ? '发布成功' : '恢复', buildSuccessCard(run, repo, recovered));
    }
  }
  state.lastRuns[run.workflow] = { runId: run.runId, attempt: run.attempt ?? 1 };
}
save();

if (!Object.keys(state.pending).length) console.log('没有待发送通知');
let index = 0;
for (const [key, item] of Object.entries(state.pending)) {
  if (preview) {
    mkdirSync(preview, { recursive: true });
    writeFileSync(join(preview, String(++index) + '.json'), JSON.stringify(item.card));
  }
  const result = live ? await deliver(item.card) : { status: 'disabled' };
  reportDelivery(item.kind, result);
  if (result.status !== 'accepted') {
    if (live) process.exitCode = 1;
    continue;
  }
  const acceptedAt = new Date().toISOString();
  if (item.signature) state = markNotified(state, item.signature, item.runId, acceptedAt);
  if (key === 'waiting') state.waiting = markWaiting(state.waiting, acceptedAt);
  delete state.pending[key];
  save();
}
