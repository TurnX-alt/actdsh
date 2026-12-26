export const SCHEMA_VERSION = 2;
export const DEFAULT_ESCALATE_AFTER = 3;

/** 失败签名：定位到 workflow + job + step。不掺入日志文本，否则一次改文案就被当成新故障。 */
export function signatureOf(failure) {
  return [failure.workflow ?? '(未知 workflow)', failure.job ?? '(未知 job)', failure.step ?? '(未知步骤)'].join(' :: ');
}

function blankEntry() {
  return {
    streak: 0,
    firstFailedAt: null,
    lastFailedAt: null,
    lastNotifiedAt: null,
    notifiedStreak: 0,
    issueNumber: null,
    lastRunId: null,
  };
}

function entries(state) {
  return (state && typeof state === 'object' && state.signatures && typeof state.signatures === 'object')
    ? state.signatures : {};
}

export function advanceTriageState(prev, events, options = {}) {
  const { nowIso } = options;
  const signatures = {};
  for (const [key, value] of Object.entries(entries(prev))) signatures[key] = { ...blankEntry(), ...value };

  for (const event of events ?? []) {
    const workflow = event.workflow ?? '(未知 workflow)';
    if (event.conclusion === 'success' && !event.idle) {
      for (const key of Object.keys(signatures)) {
        if (key.startsWith(workflow + ' :: ')) signatures[key] = blankEntry();
      }
      continue;
    }
    if (event.conclusion !== 'failure') continue;
    const key = signatureOf(event);
    const entry = { ...blankEntry(), ...(signatures[key] ?? {}) };
    // 同一个 run 重复上报（重跑同一 run 不会发生，但 triage 可能被手动重放）不该把计数推高。
    if (entry.lastRunId !== (event.runId ?? null)) {
      entry.streak = (entry.streak ?? 0) + 1;
      entry.firstFailedAt = entry.streak === 1 ? (event.observedAt ?? nowIso ?? null) : entry.firstFailedAt;
      entry.lastFailedAt = event.observedAt ?? nowIso ?? null;
      entry.lastRunId = event.runId ?? null;
    }
    signatures[key] = entry;
  }
  return { ...prev, schemaVersion: SCHEMA_VERSION, observedAt: nowIso ?? null, signatures };
}

export function decideForFailure(state, signature, options = {}) {
  const { escalateAfter = DEFAULT_ESCALATE_AFTER } = options;
  const entry = entries(state)[signature];
  if (entry === undefined) return { action: 'silence', streak: 0, reason: '状态里没有这个签名' };
  if (entry.streak === 0) return { action: 'silence', streak: 0, reason: '本轮没有推进计数（同一 run 重复上报或已复位）' };
  if (entry.streak >= escalateAfter && entry.issueNumber == null) return { action: 'escalate', streak: entry.streak };
  const since = Date.parse(entry.lastNotifiedAt ?? entry.firstFailedAt);
  if (entry.issueNumber && Date.parse(state.observedAt) - since >= 7 * 86400000) {
    return { action: 'remind', streak: entry.streak };
  }
  if (entry.streak === 1 && entry.notifiedStreak !== 1) return { action: 'notify', streak: entry.streak };
  return { action: 'silence', streak: entry.streak, reason: entry.streak >= escalateAfter
    ? '已有 issue，未到下次提醒时间' : '重复失败，等第 ' + escalateAfter + ' 次开票' };
}

/** 发过之后落到状态里；开票同理——动作与状态必须一起走，否则下一轮会再动一次。 */
export function markNotified(state, signature, runId, nowIso) {
  const signatures = { ...entries(state) };
  signatures[signature] = { ...signatures[signature], lastNotifiedAt: nowIso ?? null, notifiedRunId: runId, notifiedStreak: signatures[signature]?.streak ?? null };
  return { ...state, signatures };
}

export function markIssue(state, signature, issueNumber) {
  const signatures = { ...entries(state) };
  signatures[signature] = { ...signatures[signature], issueNumber };
  return { ...state, signatures };
}

/** 给 issue 正文用的小结：同一签名已经连续失败时，人和票都需要知道从什么时候开始算的。 */
export function describeFailure(state, signature) {
  const entry = entries(state)[signature] ?? {};
  return '连续第 ' + (entry.streak ?? 0) + ' 次失败；首次 ' + (entry.firstFailedAt ?? '未知')
    + '，最近 ' + (entry.lastFailedAt ?? '未知') + '，最近 run ' + (entry.lastRunId ?? '未知');
}
