import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OFFICIAL_FEED_TARGETS } from "../../shell/scripts/lib/official-desktop-feed.mjs";
import { findCommunity } from "../../shell/scripts/lib/community.mjs";

const repo = "TurnX-alt/actdsh";
const version = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;

function gh(...args) {
  return execFileSync("gh", args, {
    encoding: "utf8", timeout: 25_000, maxBuffer: 8_000_000,
    stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  });
}

function api(path, ...args) {
  return JSON.parse(gh("api", "repos/" + path, ...args));
}

function optional(label, read) {
  try {
    return read();
  } catch {
    console.warn("::warning::未能核实 " + label);
    return null;
  }
}

export function trustedRuns(runs, workflow) {
  return runs.filter((run) =>
    run.path === ".github/workflows/" + workflow + ".yml" &&
    run.head_branch === "main" && run.head_repository?.full_name === repo &&
    ["schedule", "workflow_dispatch"].includes(run.event) &&
    run.status === "completed" && Number.isSafeInteger(run.id)
  ).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
}

function runs(workflow, limit) {
  const path = repo + "/actions/workflows/" + workflow + ".yml/runs?branch=main&status=completed&per_page=" + limit;
  return trustedRuns(api(path).workflow_runs, workflow);
}

function readProbe(id) {
  const dir = mkdtempSync(join(tmpdir(), "actdsh-probe-"));
  try {
    gh("run", "download", String(id), "--repo", repo, "--name", "channel-snapshot", "--dir", dir);
    return JSON.parse(readFileSync(join(dir, "channel-snapshot.json"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function releases(list) {
  return list.filter((item) => !item.draft && item.tag_name?.startsWith("dsh-v") &&
    version.test(item.tag_name.slice(5)) && Number.isFinite(Date.parse(item.published_at)))
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
}

export function probe(run, snapshot, upstream) {
  const row = { id: run.id, completed: run.updated_at, conclusion: run.conclusion };
  const time = Date.parse(snapshot?.observedAt);
  if (run.conclusion !== "success" || snapshot?.schemaVersion !== 1 ||
      !(time >= Date.parse(run.created_at) && time <= Date.parse(run.updated_at) + 1000)) return row;
  const tags = upstream.filter((item) => Date.parse(item.published_at) <= time).map((item) => item.tag_name.slice(5));
  const targets = {};
  for (const id of OFFICIAL_FEED_TARGETS) {
    const target = snapshot.targets?.[id];
    if (target === null) {
      targets[id] = null;
    } else if (version.test(target?.version) && Number.isFinite(Date.parse(target.releaseDate))
      && Number.isSafeInteger(Number(target.declaredSize)) && Number(target.declaredSize) > 0) {
      const index = tags.indexOf(target.version);
      targets[id] = { version: target.version, releaseDate: target.releaseDate, lag: index < 0 ? null : index };
    }
  }
  return { ...row, observedAt: snapshot.observedAt, upstream: tags[0] ?? null, targets };
}

export function manifest(data, tag) {
  if (data?.tag !== tag.slice(5) || data.pinned?.["@deepseek-ai/dsh"] !== data.tag ||
    Object.keys(data.pinned).length !== data.pinnedCount ||
    Object.values(data.pinned).some((v) => v !== data.tag) ||
    !data.independent || typeof data.independent !== "object" || Array.isArray(data.independent) ||
    Object.entries(data.independent).some(([k, v]) => !k.startsWith("@deepseek-ai/") || !version.test(v))) {
    throw new Error("构建清单与发行版本不符");
  }
  return { pinnedCount: data.pinnedCount, independent: data.independent };
}

export function runSummary(run, jobs) {
  const aggregate = jobs?.find((job) => job.name.startsWith("聚合发布 "));
  const gate = aggregate?.steps?.find((step) => step.name === "复核官方桌面版产物（发布闸门）");
  const failures = new Set();
  for (const job of jobs ?? []) {
    if (job.conclusion !== "failure") continue;
    const step = job.steps?.find((s) => s.conclusion === "failure");
    if (job.name.startsWith("探测上游")) failures.add("上游探测");
    else if (job.name.includes("构建并验证")) {
      const platform = job.name.split("构建并验证").at(-1).trim();
      const title = { "windows-x64": "Windows", "linux-x64": "Linux" }[platform] ?? "桌面版";
      failures.add(title + (/用户视角|端到端|E2E/i.test(step?.name) ? "启动验证" : "构建"));
    } else if (job === aggregate) {
      failures.add(gate?.conclusion === "failure" ? "官方产物复核"
        : step?.name.startsWith("创建 release") ? "发布或回读" : "聚合发布");
    }
  }
  return {
    id: run.id, completed: run.updated_at, conclusion: run.conclusion,
    failedStages: [...failures],
    release: aggregate?.conclusion ?? "unknown",
    gate: gate?.conclusion ?? (aggregate?.conclusion === "skipped" ? "skipped" : "unknown"),
    verifiedAt: gate?.completed_at ?? null,
  };
}

export function evidence(release, run, jobs) {
  const job = jobs?.find((item) => item.name === "聚合发布 " + release.tag_name);
  if (!job || job.conclusion !== "success"
      || !(Date.parse(job.started_at) <= Date.parse(release.published_at) &&
          Date.parse(release.published_at) <= Date.parse(job.completed_at))) return null;
  const summary = runSummary(run, jobs);
  const section = release.body?.split(/^## 官方桌面版产物复核\s*$/m);
  const result = section?.length > 1 && section.at(-1).trimStart().match(/^- 官方 win-x64 ([\w.-]+) 复核通过：\d+ 字节，sha512 ([A-Za-z0-9+/]{16})… 与通道声明一致(?:\s|$)/);
  return {
    ...summary,
    official: summary.gate === "success" && result && version.test(result[1])
      ? { version: result[1], prefix: result[2] } : null,
  };
}

function publication(release, history, jobs) {
  const tag = release.tag_name;
  const publishedAt = release.published_at;
  const run = history.find((item) => Date.parse(item.created_at) <= Date.parse(publishedAt) &&
    Date.parse(item.updated_at) >= Date.parse(publishedAt));
  const packages = [];
  const asset = (name) => release.assets.find((a) => a.name === name && a.state === "uploaded" && a.size > 0);
  for (const [platform, file] of [
    ["windows", "actdsh-win-x64-" + tag.slice(5) + ".zip"],
    ["linux", "actdsh-linux-x64-" + tag.slice(5) + ".tar.gz"],
  ]) {
    if (!asset(file)) continue;
    const name = "upstream-versions-" + platform + "-x64.json";
    const json = asset(name);
    const data = json && json.size <= 1_000_000 && Number.isSafeInteger(json.id)
      ? optional(name, () => manifest(api(repo + "/releases/assets/" + json.id, "-H", "Accept: application/octet-stream"), tag))
      : null;
    packages.push({ platform, file, manifest: data ? { name, ...data } : null });
  }
  return { tag, publishedAt, prerelease: release.prerelease, packages,
    run: run ? evidence(release, run, jobs(run)) : null };
}

export async function releaseChannels(readPage) {
  let release;
  try {
    const first = await readPage(1);
    release = releases(first)[0];
    const community = await findCommunity((page) => page === 1 ? first : readPage(page));
    return { release, community };
  } catch {
    return { release };
  }
}

async function collect() {
  const upstream = optional("上游版本列表", () => releases(api("deepseek-ai/deepseek-harness/releases?per_page=100"))) ?? [];
  const history = optional("通道探针记录", () => runs("probe-official-desktop", 20)) ?? [];
  const probes = history.slice(0, 10).map((run) => probe(run,
    run.conclusion === "success" ? optional("探针快照 " + run.id, () => readProbe(run.id)) : null, upstream,
  ));
  const builds = optional("发布运行记录", () => runs("release-desktop", 100)) ?? [];
  const jobsByRun = new Map();
  function jobs(run) {
    if (!jobsByRun.has(run.id)) jobsByRun.set(run.id, optional("发布步骤 " + run.id,
      () => api(repo + "/actions/runs/" + run.id + "/attempts/" + run.run_attempt + "/jobs?per_page=100").jobs));
    return jobsByRun.get(run.id);
  }
  const latest = builds[0] ? runSummary(builds[0], jobs(builds[0])) : null;
  const { release, community } = await releaseChannels((page) => api(repo + "/releases?per_page=100&page=" + page));
  if (community === undefined) console.warn("::warning::未能核实社区稳定版");
  const published = release ? publication(release, builds, jobs) : null;
  if (!probes.length && !published && !latest && !community) throw new Error("没有可核对的 GitHub 记录，停止部署");
  return { schema: 1, generatedAt: new Date().toISOString(), probes, latest, published, community };
}

if (import.meta.main) {
  const snapshot = await collect();
  writeFileSync(new URL("../public/verification.json", import.meta.url), JSON.stringify(snapshot, null, 2) + "\n");
  console.log("探针 " + snapshot.probes.length + " 轮，最近发布任务 " + (snapshot.latest?.id ?? "未知")
    + "，发行版本 " + (snapshot.published?.tag ?? "未知")
    + "，社区稳定版 " + (snapshot.community === null ? "暂无" : snapshot.community?.tag ?? "未知"));
}
