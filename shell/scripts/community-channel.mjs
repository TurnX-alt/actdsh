import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { communityRelease, promotionBody } from './lib/community.mjs';
import { releaseAssets } from './lib/release-assets.mjs';
import { compareVersions, parseVersion } from './lib/version-line.mjs';
import history from '../../e2e/migration/history.json' with { type: 'json' };

const repo = 'TurnX-alt/actdsh';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function api(path, payload) {
  const args = ['api', 'repos/' + repo + '/' + path];
  if (payload) args.push('--method', 'PATCH', '--input', '-');
  return JSON.parse(execFileSync('gh', args, {
    encoding: 'utf8', timeout: 45000, maxBuffer: 10_000_000, input: payload && JSON.stringify(payload),
  }));
}

export function publishedTag(run, jobs) {
  if (run.path !== '.github/workflows/release-desktop.yml' || run.head_repository?.full_name !== repo ||
      run.head_branch !== 'main' || !['schedule', 'workflow_dispatch'].includes(run.event) ||
      run.status !== 'completed' || run.conclusion !== 'success') throw new Error('无法确认主分支发布来源');
  const publish = jobs.find(job => job.name.startsWith('聚合发布 '));
  if (publish?.conclusion === 'skipped') return null;
  const success = name => jobs.some(job => job.name === 'build / 构建并验证 ' + name && job.conclusion === 'success');
  if (!success('linux-x64') || !success('windows-x64') || publish?.conclusion !== 'success' ||
      !publish.steps.some(step => step.name === '复核官方桌面版产物（发布闸门）' && step.conclusion === 'success')) {
    throw new Error('缺少双平台成品或官方复核证据');
  }
  return publish.name.slice('聚合发布 '.length);
}

export function planCandidate(list, runId, tag) {
  const items = list.filter(r => !r.draft && r.tag_name.startsWith('dsh-v') && parseVersion(r.tag_name.slice(5)))
    .sort((a, b) => compareVersions(b.tag_name.slice(5), a.tag_name.slice(5)));
  const release = items[0];
  if (!release || tag && tag !== release.tag_name) throw new Error('候选不是最新可用版本');
  const version = release.tag_name.slice(5);
  const body = promotionBody(release, runId);
  const names = releaseAssets(release.tag_name);
  const assets = names.map(name => release.assets.find(file => file.name === name));
  for (const file of assets) {
    if (!release.body.split(/\r?\n/).includes('- ' + file.name + ' ' + file.digest.slice(7))) {
      throw new Error('实际附件与发行说明摘要不一致 ' + file.name);
    }
  }
  const sources = new Map(Object.entries(history));
  const lines = new Set([...sources.keys()].map(v => v.split('-')[0]));
  const stable = communityRelease(items);
  for (const item of items.slice(1)) {
    const prior = item.tag_name.slice(5);
    const line = prior.split('-')[0];
    if (lines.has(line) && stable?.tag !== item.tag_name && item !== items[1]) continue;
    const file = item.assets.find(f => f.name === 'actdsh-win-x64-' + prior + '.zip');
    if (file?.state !== 'uploaded' || !/^sha256:[a-f0-9]{64}$/.test(file.digest)) throw new Error('缺少历史包摘要 ' + prior);
    if (!sources.has(prior)) sources.set(prior, file.digest.slice(7));
    lines.add(line);
  }
  const matrix = [...sources].map(([previous, sha256]) => {
    const entry = items.find(item => item.tag_name === 'dsh-v' + previous);
    const archive = entry?.assets.find(f => f.name === 'actdsh-win-x64-' + previous + '.zip');
    if (archive?.state !== 'uploaded' || archive.digest !== 'sha256:' + sha256 || compareVersions(previous, version) >= 0) {
      throw new Error('历史包不可用或已被替换 ' + previous);
    }
    return { previous, sha256 };
  });
  return {
    release, body, matrix, version, tag: release.tag_name, windows: assets[0].digest.slice(7),
    signature: hash([release.id, release.updated_at, release.body, body, assets.map(f => [f.id, f.size, f.digest]), matrix]),
  };
}

function main() {
  const { GITHUB_RUN_ID, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_REPOSITORY, SOURCE_RUN, CHECKED_SIGNATURE } = process.env;
  if (GITHUB_REPOSITORY !== repo) throw new Error('仅支持本仓库发行记录');
  const runId = Number(GITHUB_RUN_ID);
  const pr = GITHUB_EVENT_NAME === 'pull_request';
  let tag;
  let job;
  if (!pr) {
    if (GITHUB_REF !== 'refs/heads/main' || !['workflow_run', 'workflow_dispatch'].includes(GITHUB_EVENT_NAME) ||
        !/^[1-9]\d+$/.test(SOURCE_RUN)) throw new Error('缺少主分支发布任务');
    const path = 'actions/runs/' + SOURCE_RUN;
    const run = api(path);
    const { jobs } = api(path + '/attempts/' + run.run_attempt + '/jobs?per_page=100');
    tag = publishedTag(run, jobs);
    if (!tag) {
      if (CHECKED_SIGNATURE) throw new Error('验收期间发布记录发生变化');
      console.log('本轮没有新发行包');
      return;
    }
    job = jobs.find(j => j.name === '聚合发布 ' + tag);
  }
  const list = [];
  for (let page = 1; ; page++) {
    const records = api('releases?per_page=100&page=' + page);
    list.push(...records);
    if (records.length < 100) break;
  }
  const plan = planCandidate(list, runId, tag);
  const { release, body, signature, version, windows, matrix } = plan;
  if (job && !(Date.parse(job.started_at) <= Date.parse(release.published_at) &&
    Date.parse(release.published_at) <= Date.parse(job.completed_at))) throw new Error('发行时间与发布任务不符');
  if (!pr && body === release.body) {
    console.log('此版本已经晋级');
    return;
  }
  if (process.argv[2] === 'preview') {
    if (signature !== CHECKED_SIGNATURE) throw new Error('候选包与待验收的快照不一致');
    const path = new URL('../../panel/public/verification.json', import.meta.url);
    const snapshot = JSON.parse(readFileSync(path, 'utf8'));
    snapshot.community = communityRelease([{ ...release, body }]);
    if (!snapshot.community) throw new Error('候选社区推荐不可读');
    writeFileSync(path, JSON.stringify(snapshot));
    console.log('已生成候选推荐的临时快照', snapshot.community.tag);
    return;
  }
  if (process.argv[2] === 'publish') {
    if (pr || !CHECKED_SIGNATURE || signature !== CHECKED_SIGNATURE) throw new Error('验收期间发行或历史包发生变化');
    const path = 'releases/' + release.id;
    api(path, { body, prerelease: release.prerelease });
    const updated = api(path);
    if (updated.body !== body || updated.prerelease !== release.prerelease || communityRelease([updated])?.runId !== runId) {
      throw new Error('无法确认社区推荐已写入');
    }
    console.log('已确认社区推荐 ' + tag + '，上游发布标记保持不变');
    return;
  }
  const examples = new Set(['0.1.0-rc.7', '0.1.0-rc.8', '0.1.3-alpha.2', '0.1.5-alpha.1', '0.2.3-alpha.4']);
  const include = pr && process.env.DRAFT_PR === 'true' ? matrix.filter(item => examples.has(item.previous)) : matrix;
  const outputs = { tag: plan.tag, version, windows, signature, matrix: JSON.stringify({ include }) };
  for (const [key, value] of Object.entries(outputs)) appendFileSync(process.env.GITHUB_OUTPUT, key + '=' + value + '\n');
  console.log(plan.tag, '历史来源', include.map(item => item.previous).join(', '));
}

if (import.meta.main) main();
