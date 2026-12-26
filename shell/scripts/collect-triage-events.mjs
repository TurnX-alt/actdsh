import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { verifyPublication } from './lib/release-assets.mjs';
import { runEvents } from './lib/run-events.mjs';

const root = process.argv[2];
const repo = process.env.GITHUB_REPOSITORY;
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const source = read(process.env.GITHUB_EVENT_PATH).workflow_run;
if (source.head_repository?.full_name !== repo || source.head_branch !== 'main' ||
    !['schedule', 'workflow_dispatch'].includes(source.event)) throw new Error('忽略非主分支或非受信触发');

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8', timeout: 45000, maxBuffer: 12000000 });
}
function api(path) {
  return JSON.parse(gh('api', 'repos/' + repo + '/' + path));
}
function download(id, name, dir, file) {
  gh('run', 'download', String(id), '--repo', repo, '--name', name, '--dir', join(root, dir));
  return read(join(root, dir, file));
}
function runs(workflow) {
  return api('actions/workflows/' + workflow + '.yml/runs?branch=main&per_page=50').workflow_runs
    .filter((run) => run.head_repository?.full_name === repo && run.status === 'completed');
}

const candidates = runs('alert-triage').filter((run) => run.event === 'workflow_run' && run.conclusion !== 'skipped');
const ids = new Set(candidates.map((run) => run.id));
ids.add(Number(process.env.GITHUB_RUN_ID));
const artifacts = api('actions/artifacts?name=triage-state&per_page=100').artifacts;
const previous = artifacts.filter((a) => !a.expired && ids.has(a.workflow_run?.id))
  .sort((a, b) => b.id - a.id)[0];
if (!previous && candidates.some((run) => run.conclusion === 'success')) {
  throw new Error('找不到可信分诊记录，停止以免从零计数');
}
const state = previous && download(previous.workflow_run.id, 'triage-state', 'prev', 'triage-state.json');
const jobs = api('actions/runs/' + source.id + '/attempts/' + source.run_attempt + '/jobs?per_page=100').jobs;
const events = runEvents(source, jobs);
const [event] = events;
if (event.publishedTag) verifyPublication(api('releases/tags/' + event.publishedTag), event.publishedTag);
if (event.workflow === '桌面版发布' && jobs.some((job) => job.name === '探测上游新 tag' && job.conclusion === 'success')) {
  const waiting = jobs.some((job) => job.steps?.some((s) => s.name === '保存等待观测' && s.conclusion === 'success'));
  event.waiting = waiting ? download(source.id, 'waiting-reading', 'now', 'waiting-now.json') : null;
}
if (event.workflow === '官方桌面版通道探针' && event.conclusion === 'success') {
  event.snapshot = download(source.id, 'channel-snapshot', 'now', 'channel-snapshot.json');
  if (!state?.channel) {
    const baseline = runs('probe-official-desktop').find((run) => run.id < source.id && run.conclusion === 'success');
    if (baseline) event.baseline = download(baseline.id, 'channel-snapshot', 'base', 'channel-snapshot.json');
  }
}
writeFileSync(join(root, 'events.json'), JSON.stringify(events, null, 1) + '\n');
