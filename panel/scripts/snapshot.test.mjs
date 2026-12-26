import assert from "node:assert/strict";
import test from "node:test";
import { evidence, manifest, probe, releaseChannels, releases, runSummary, trustedRuns } from "./snapshot.mjs";
import { fixtureRelease } from "../../shell/scripts/lib/community-fixture.mjs";
import { promotionBody } from "../../shell/scripts/lib/community.mjs";

const run = {
  id: 1234,
  head_branch: "main", head_repository: { full_name: "TurnX-alt/actdsh" },
  path: ".github/workflows/probe-official-desktop.yml",
  event: "schedule", status: "completed", conclusion: "success",
  created_at: "2026-11-09T06:30:00Z", updated_at: "2026-11-09T06:31:00Z",
};

test("仅采集本仓库主分支已完成的定时或手动任务", () => {
  const changes = [
    { head_branch: "other" }, { head_repository: { full_name: "outside/actdsh" } },
    { path: ".github/workflows/another.yml" }, { event: "pull_request" },
    { status: "in_progress" }, { event: "push" },
  ];
  const manual = { ...run, id: 2345, event: "workflow_dispatch", updated_at: "2026-11-10T06:31:00Z" };
  const result = trustedRuns([run, ...changes.map((item) => ({ ...run, ...item })), manual], "probe-official-desktop");
  assert.deepEqual(result.map((item) => item.id), [2345, 1234]);
});

const snapshot = {
  schemaVersion: 1,
  observedAt: "2026-11-09T06:30:10Z",
  targets: {
    "win-x64": { version: "0.2.2-rc.1", declaredSize: "123", releaseDate: "2026-11-05T01:11:00Z" },
    "mac-arm64": null,
  },
};
const upstream = releases([
  { tag_name: "dsh-v0.2.2-rc.1", published_at: "2026-11-05T01:11:00Z" },
  { tag_name: "dsh-v0.2.2-rc.3", published_at: "2026-11-09T07:12:00Z" },
  { tag_name: "dsh-v0.2.2-rc.2", published_at: "2026-11-07T08:12:00Z" },
  { tag_name: "dsh-v0.3.0", published_at: "2026-11-07T18:12:00Z", draft: true },
  { tag_name: "other-v1.0.0", published_at: "2026-11-08T01:12:00Z" },
]);

test("历史版本差距仅统计观测时已发布的 dsh 版本，区分通道缺席和未观测", () => {
  const row = probe(run, snapshot, upstream);
  assert.equal(row.upstream, "0.2.2-rc.2");
  assert.equal(row.targets["win-x64"].lag, 1);
  assert.equal(row.targets["mac-arm64"], null);
  assert.equal(row.targets["mac-x64"], undefined);
  assert.equal(probe(run, snapshot, []).targets["win-x64"].lag, null);
});

test("失败、缺少快照或时间不属于本轮时，不补写可达记录", () => {
  assert.equal(probe({ ...run, conclusion: "failure" }, snapshot, upstream).targets, undefined);
  assert.equal(probe(run, null, upstream).targets, undefined);
  assert.equal(probe(run, { ...snapshot, observedAt: "2026-11-08T06:30:10Z" }, upstream).targets, undefined);
});

const release = {
  tag_name: "dsh-v0.2.3-alpha.4",
  body: "## 官方桌面版产物复核\n\n- 官方 win-x64 0.2.2-rc.5 复核通过：299594368 字节，sha512 fuoQRNZstCSpgmXp… 与通道声明一致\n",
  published_at: "2026-11-09T06:30:38Z",
};
const job = {
  name: "聚合发布 " + release.tag_name, conclusion: "success",
  started_at: run.created_at, completed_at: run.updated_at,
  steps: [{ name: "复核官方桌面版产物（发布闸门）", conclusion: "success" }],
};

test("最新预发布和较早的社区推荐分别保留各自的版本、验收记录和附件", async () => {
  const recommended = fixtureRelease("1.2.0-rc.1");
  recommended.body = promotionBody(recommended, 5678);
  const page = Array.from({ length: 100 }, (_, i) => ({
    ...release, draft: false, prerelease: true, tag_name: "dsh-v1.3.0-alpha." + (101 - i),
    published_at: new Date(Date.parse(recommended.published_at) + (100 - i) * 1000).toISOString(),
  }));
  const result = await releaseChannels((number) => number === 1 ? page : [recommended]);
  assert.equal(result.release.tag_name, page[0].tag_name);
  assert.equal(result.community.tag, recommended.tag_name);
  assert.equal(result.community.prerelease, true);
  assert.equal(result.community.runId, 5678);
  for (const [platform, extension] of [["windows", ".zip"], ["linux", ".tar.gz"]]) {
    const file = recommended.assets.find((asset) => asset.name.endsWith(extension));
    assert.equal(result.community[platform].url, file.browser_download_url);
    assert.equal(result.community[platform].digest, file.digest);
  }
});

test("没有推荐和证据读取失败分开显示，附件失效不影响原始发行记录", async () => {
  const item = fixtureRelease("1.2.0-rc.1");
  assert.equal((await releaseChannels(() => [item])).community, null);
  assert.equal((await releaseChannels(() => { throw new Error("网络不可用"); })).community, undefined);
  item.body = promotionBody(item, 5678);
  item.assets = item.assets.filter((asset) => !asset.name.endsWith(".tar.gz"));
  const result = await releaseChannels(() => [item]);
  assert.equal(result.community, undefined);
  assert.equal(result.release.tag_name, item.tag_name);
});

test("发布 tag、时间和复核步骤均匹配时，才展示该次官方安装包的哈希前缀", () => {
  assert.deepEqual(evidence(release, run, [job]).official, {
    version: "0.2.2-rc.5", prefix: "fuoQRNZstCSpgmXp",
  });
  assert.equal(evidence(release, run, [{ ...job, name: "聚合发布 dsh-v0.2.3-alpha.3" }]), null);
  assert.equal(evidence({ ...release, published_at: "2026-11-11T01:00:00Z" }, run, [job]), null);
  assert.equal(evidence(release, run, [{ ...job, steps: [] }]).official, null);
  assert.equal(evidence({ ...release, body: "" }, run, [job]).official, null);
  assert.equal(evidence({ ...release, body: release.body.split("\n\n")[1] }, run, [job]).official, null);
});

test("空跑、构建失败、复核失败是不同结论", () => {
  const skipped = [{ ...job, conclusion: "skipped", steps: [] }];
  const failure = { ...run, conclusion: "failure" };
  const idle = runSummary(run, skipped);
  assert.equal(idle.conclusion, "success");
  assert.equal(idle.release, "skipped");
  assert.equal(runSummary(failure, skipped).gate, "skipped");
  const failedJob = { ...job, conclusion: "failure", steps: [{ ...job.steps[0], conclusion: "failure" }] };
  assert.equal(runSummary(failure, [failedJob]).gate, "failure");
  assert.deepEqual(runSummary(failure, [failedJob]).failedStages, ["官方产物复核"]);
  assert.equal(evidence(release, failure, [failedJob]), null);
  assert.equal(runSummary(run, null).gate, "unknown");
});

test("平台失败位置、发布读回和上次成功的门禁证据互不覆盖", () => {
  const failure = { ...run, id: 4567, conclusion: "failure" };
  const failed = (name, step) => ({ name, conclusion: "failure", steps: [{ name: step, conclusion: "failure" }] });
  const build = runSummary(failure, [
    failed("构建并验证 windows-x64", "内嵌官方 Node 运行时"),
    failed("构建并验证 linux-x64", "用户视角验证"),
    { name: job.name, conclusion: "skipped", steps: [] },
  ]);
  assert.deepEqual(build.failedStages, ["Windows构建", "Linux启动验证"]);
  assert.equal(build.gate, "skipped");
  const publish = failed(job.name, "创建 release 并一次性挂齐全部产物");
  publish.steps.unshift(...job.steps);
  const latest = runSummary(failure, [publish]);
  assert.deepEqual(latest.failedStages, ["发布或回读"]);
  assert.equal(latest.gate, "success");
  assert.equal(evidence(release, failure, [publish]), null);
  const previous = evidence(release, run, [job]);
  assert.notEqual(previous.id, latest.id);
  assert.equal(previous.official.prefix, "fuoQRNZstCSpgmXp");
});

test("依赖清单的主包、版本和数量必须与发行版本相符", () => {
  const data = { tag: "1.0.0", pinned: { "@deepseek-ai/dsh": "1.0.0" }, pinnedCount: 1, independent: {} };
  assert.equal(manifest(data, "dsh-v1.0.0").pinnedCount, 1);
  assert.throws(() => manifest(data, "dsh-v1.1.0"));
  assert.throws(() => manifest({ ...data, pinnedCount: 2 }, "dsh-v1.0.0"));
  assert.throws(() => manifest({ ...data, pinned: { "@deepseek-ai/dsh": "1.1.0" } }, "dsh-v1.0.0"));
});
