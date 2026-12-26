// 飞书交互卡片（Card JSON 2.0，自定义机器人 webhook 形态）的构造与通道快照差异。
//
// 自定义机器人是单向的：卡片只允许 open_url 导航，绝不放 callback、form、输入控件。

export const SCHEMA_VERSION = '2.0';

const THEME_BY_LEVEL = { failure: 'red', channel: 'orange', waiting: 'yellow', success: 'green' };

function plain(content) {
  return { tag: 'plain_text', content: String(content) };
}

function metric(label, value) {
  return {
    tag: 'column',
    width: 'weighted',
    weight: 1,
    vertical_spacing: '4px',
    elements: [
      { tag: 'div', text: { tag: 'plain_text', content: label, text_color: 'grey', text_size: 'notation' } },
      { tag: 'div', text: { tag: 'plain_text', content: String(value), text_size: 'normal' } },
    ],
  };
}

function openUrlBehavior(url) {
  return { type: 'open_url', default_url: url, pc_url: url, ios_url: url, android_url: url };
}

function linkButton(text, url, type) {
  return {
    tag: 'button',
    text: plain(text),
    type,
    size: 'medium',
    width: 'fill',
    behaviors: [openUrlBehavior(url)],
  };
}

/**
 * 构造一张 webhook 信封卡片。
 * @param spec - {{ level, title, subtitle, summary, metrics: [[label, value]], links: [[text, url]], detail? }}
 */
export function buildAlertCard(spec) {
  const level = spec.level ?? 'channel';
  if (THEME_BY_LEVEL[level] === undefined) throw new Error('未知告警级别: ' + level);
  const elements = [{ tag: 'markdown', content: spec.summary, text_align: 'left', text_size: 'normal' }];
  if (Array.isArray(spec.metrics) && spec.metrics.length > 0) {
    elements.push({
      tag: 'column_set',
      flex_mode: spec.metrics.length > 2 ? 'bisect' : 'stretch',
      horizontal_spacing: '8px',
      columns: spec.metrics.slice(0, 4).map(([label, value]) => metric(label, value)),
    });
  }
  if (typeof spec.detail === 'string' && spec.detail !== '') {
    elements.push({
      tag: 'collapsible_panel',
      expanded: false,
      header: { title: plain('细节') },
      border: { color: 'grey' },
      elements: [{ tag: 'markdown', content: spec.detail, text_size: 'notation' }],
    });
  }
  for (const [i, [text, url]] of (spec.links ?? []).entries()) {
    if (url) elements.push(linkButton(text, url, i === 0 ? 'primary_filled' : 'default'));
  }
  return {
    msg_type: 'interactive',
    card: {
      schema: SCHEMA_VERSION,
      config: { update_multi: true, width_mode: 'compact', summary: { content: spec.title } },
      header: {
        template: THEME_BY_LEVEL[level],
        title: plain(spec.title),
        ...(spec.subtitle === undefined ? {} : { subtitle: plain(spec.subtitle) }),
        padding: '12px',
      },
      body: { direction: 'vertical', padding: '12px', vertical_spacing: '12px', elements },
    },
  };
}

// ---- 通道快照差异 ----

/**
 * 归一化探针读数成可比快照。只留会「变」的字段；URL 里的版本串与时间戳才是语义。
 * @param readings - [{ target, present, version?, declaredSize?, releaseDate? }]
 */
export function snapshotOf(readings, observedAt) {
  const targets = {};
  for (const r of readings) targets[r.target] = r.present
    ? { version: r.version ?? null, declaredSize: r.declaredSize ?? null, releaseDate: r.releaseDate ?? null }
    : null;
  return { schemaVersion: 1, observedAt, targets };
}

/**
 * 两份快照的语义差异。缺席→在架、在架→缺席、版本变、大小变、发布时间变都算变化。
 * @returns {Array<{target, kind, from, to}>} 空数组表示「什么都没变」，此时不该发通知。
 */
export function diffSnapshots(previous, current) {
  if (previous == null || typeof previous !== 'object') {
    return [{ target: '*', kind: 'first-snapshot', from: null, to: current.observedAt ?? null }];
  }
  const changes = [];
  const prevTargets = previous.targets ?? {};
  const nextTargets = current.targets ?? {};
  for (const target of new Set([...Object.keys(prevTargets), ...Object.keys(nextTargets)])) {
    const a = prevTargets[target];
    const b = nextTargets[target];
    if ((a == null) !== (b == null)) {
      changes.push({ target, kind: a == null ? 'appeared' : 'disappeared', from: a?.version ?? null, to: b?.version ?? null });
      continue;
    }
    if (a == null) continue;
    for (const field of ['version', 'declaredSize', 'releaseDate']) {
      if (a[field] !== b[field]) changes.push({ target, kind: field, from: a[field] ?? null, to: b[field] ?? null });
    }
  }
  return changes;
}

/** 把差异列表渲染成卡片。first-snapshot 是初始化，不发通知（否则每次重部署都骚扰一次）。 */
export function buildChannelChangeCard(changes, context) {
  const meaningful = changes.filter((c) => c.kind !== 'first-snapshot');
  if (meaningful.length === 0) return null;
  const lines = meaningful.map((c) => '- **' + c.target + '** ' + labelOfChange(c));
  return buildAlertCard({
    level: 'channel',
    title: '官方桌面版通道变了',
    subtitle: context.repo + ' · ' + (context.observedAt ?? ''),
    summary: lines.join('\n'),
    metrics: [['变化条数', meaningful.length], ['通道', Object.keys(context.current?.targets ?? {}).length]],
    links: typeof context.runUrl === 'string' ? [['查看 run', context.runUrl]] : [],
    detail: context.detail,
  });
}

function labelOfChange(change) {
  if (change.kind === 'appeared') return '从缺席变为在架（' + change.to + '）';
  if (change.kind === 'disappeared') return '通道消失了（曾为 ' + change.from + '）';
  if (change.kind === 'version') return '版本 ' + change.from + ' → ' + change.to;
  if (change.kind === 'declaredSize') return '声明大小 ' + change.from + ' → ' + change.to;
  if (change.kind === 'releaseDate') return '发布时间 ' + change.from + ' → ' + change.to;
  return change.kind + ' ' + change.from + ' → ' + change.to;
}

export function buildFailureCard(failure, context) {
  return buildAlertCard({
    level: 'failure',
    title: failure.workflow + ' ' + (failure.label ?? '失败'),
    subtitle: context.repo,
    summary: '**' + failure.job + '** · `' + failure.step + '`\n\n' + failure.excerpt,
    metrics: [['run', failure.runId], ['触发', failure.event], ['分支', failure.branch]],
    links: [['查看失败记录', failure.runUrl], ['查看问题', failure.issueUrl]],
  });
}

/**
 * 等待卡片（黄）。第三类信号：一直绿着一事无成。
 * 已等时长由调用方算好传入——builder 里不读时钟，这样「超阈值那一刻」的判定才可测。
 */
export function buildWaitingCard(state, context) {
  const hours = Number.isFinite(context.hours) ? context.hours.toFixed(1) : String(context.hours);
  return buildAlertCard({
    level: 'waiting',
    title: '上游家族还没发齐 ' + state.tag,
    subtitle: context.repo,
    summary: '同一个 tag 已经等了 **' + hours + ' 小时**（阈值 '
      + (context.thresholdHours ?? 12) + ' 小时），还差 ' + state.missingCount + ' 个包。\n\n'
      + '本轮未启动桌面构建，请核对缺失包的发布状态。',
    metrics: [['tag', state.tag], ['已等', hours + ' h'], ['缺失', state.missingCount], ['首次等待', state.firstSeenAt]],
    links: typeof context.runUrl === 'string' && context.runUrl !== '' ? [['查看本轮 run', context.runUrl]] : [],
    detail: (state.missing ?? []).map((name) => '- ' + name).join('\n'),
  });
}

/**
 * 兜底脱敏：卡片里绝不允许出现 webhook 或 token。发送脚本与探针都不该把 URL 塞进正文。
 * 命中即抛错——把密钥留在日志里比发不出通知糟得多。
 */
export function assertNoSecrets(card, secrets = []) {
  const text = JSON.stringify(card);
  for (const secret of secrets.filter((s) => typeof s === 'string' && s.length > 8)) {
    if (text.includes(secret)) throw new Error('卡片内容含疑似密钥，拒绝发送');
  }
  return card;
}

export function buildSuccessCard(run, repo, recovered) {
  const release = run.publishedTag;
  const title = release ? release + ' 已发布' : run.workflow + ' 已恢复';
  return buildAlertCard({
    level: 'success',
    title,
    subtitle: repo,
    summary: [
      release && '已核对 Windows 和 Linux 下载包及两份构建清单。',
      recovered.length > 0 && ('**已恢复**\n' + recovered.map((failure) => '- ' + failure).join('\n')),
    ].filter(Boolean).join('\n\n'),
    metrics: [['运行', run.runId], ['触发', run.event]],
    links: [
      ...(release ? [['查看发布', 'https://github.com/' + repo + '/releases/tag/' + release]] : []),
      ['查看运行', run.runUrl],
    ],
  });
}
