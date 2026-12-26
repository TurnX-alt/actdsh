import test from 'node:test';
import assert from 'node:assert/strict';
import { communityRelease, promotionBody } from './community.mjs';
import { fixtureRelease } from './community-fixture.mjs';
import { planCandidate, publishedTag } from '../community-channel.mjs';
import history from '../../../e2e/migration/history.json' with { type: 'json' };

function example() {
  const candidate = fixtureRelease();
  candidate.body = candidate.assets.map(file => '- ' + file.name + ' ' + file.digest.slice(7)).join('\n');
  const older = Object.entries(history).map(([version, digest]) => {
    const release = fixtureRelease(version);
    release.assets[0].digest = 'sha256:' + digest;
    return release;
  });
  return [candidate, ...older];
}

test('只有实际发布任务完成双平台及官方安装器验证后才受理候选', () => {
  const run = { path: '.github/workflows/release-desktop.yml', head_repository: { full_name: 'TurnX-alt/actdsh' },
    head_branch: 'main', event: 'schedule', status: 'completed', conclusion: 'success' };
  const jobs = ['windows', 'linux'].map(name => ({ name: 'build / 构建并验证 ' + name + '-x64', conclusion: 'success' }));
  jobs.push({ name: '聚合发布 dsh-v1.0.0', conclusion: 'success',
    steps: [{ name: '复核官方桌面版产物（发布闸门）', conclusion: 'success' }] });
  assert.equal(publishedTag(run, jobs), 'dsh-v1.0.0');
  assert.throws(() => publishedTag({ ...run, head_branch: 'preview' }, jobs));
  assert.throws(() => publishedTag({ ...run, conclusion: 'cancelled' }, jobs));
  assert.throws(() => publishedTag(run, jobs.slice(1)));
  jobs[2].steps[0].conclusion = 'failure';
  assert.throws(() => publishedTag(run, jobs));
  jobs[2].conclusion = 'skipped';
  assert.equal(publishedTag(run, jobs), null);
});

test('候选与历史包都锁定摘要，验收期间替换文件、更新说明或出现新版均会阻止原计划', () => {
  const list = example();
  const plan = planCandidate(list, 20);
  assert.ok(plan.matrix.some(entry => entry.previous === '0.1.0-rc.7'));
  assert.ok(plan.matrix.some(entry => entry.previous === '0.2.3-alpha.4'));
  list[0].body += '\n补充信息';
  assert.notEqual(planCandidate(list, 20).signature, plan.signature);
  list[0].assets[1].id++;
  assert.notEqual(planCandidate(list, 20).signature, plan.signature);
  assert.throws(() => planCandidate(list, 20, 'dsh-v0.1.0-rc.7'));
  list[1].assets[0].digest = 'sha256:' + 'a'.repeat(64);
  assert.throws(() => planCandidate(list, 20));
  const changed = example();
  changed[0].assets[1].digest = 'sha256:' + 'b'.repeat(64);
  assert.throws(() => planCandidate(changed, 20));
});

test('同一版重复晋级保留第一次验收与原文，未验收的更高版本和晚到的旧版不会取代它', () => {
  const release = fixtureRelease('1.0.0-rc.10');
  const original = release.body;
  release.body = promotionBody(release, 90);
  assert.ok(release.body.endsWith(original));
  assert.ok(release.body.includes('上游仍为预发布版'));
  assert.equal(promotionBody(release, 91), release.body);
  const older = fixtureRelease('1.0.0-rc.9');
  older.body = promotionBody(older, 100);
  assert.equal(communityRelease([older, fixtureRelease('2.0.0'), release]).runId, 90);
  release.assets[0].id++;
  assert.throws(() => communityRelease([release]));
});
