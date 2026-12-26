export type StatusLevel = "up" | "degraded" | "down" | "unknown";
type Reading = { version: string; releaseDate: string; lag: number | null };
interface Probe {
  id: number;
  completed: string;
  conclusion: string;
  observedAt?: string;
  upstream?: string;
  targets?: Record<string, Reading | null>;
}

interface Run {
  id: number;
  completed: string;
  conclusion: string;
  release: string;
  gate: string;
  failedStages: string[];
  verifiedAt: string | null;
}

interface Published {
  tag: string;
  publishedAt: string;
  prerelease: boolean;
  packages: {
    platform: "windows" | "linux";
    file: string;
    manifest: { name: string; pinnedCount: number; independent: Record<string, string> } | null;
  }[];
  run: (Run & { official: { version: string; prefix: string } | null }) | null;
}

type Archive = { url: string; digest: string; size: number };

interface Community {
  tag: string;
  prerelease: boolean;
  runId: number;
  windows: Archive;
  linux: Archive;
}

interface Snapshot {
  schema: number;
  generatedAt: string;
  latest: Run | null;
  published: Published | null;
  community?: Community | null;
  probes: Probe[];
}

export const repo = "https://github.com/TurnX-alt/actdsh";
export const runUrl = (id: number) => repo + "/actions/runs/" + id;
export const snapshotUrl = import.meta.env.BASE_URL + "verification.json";

function communityChannel(value: Community | null | undefined) {
  if (value == null) return value;
  if (!/^dsh-v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(value.tag) || typeof value.prerelease !== "boolean" ||
    !Number.isSafeInteger(value.runId) || value.runId <= 0) return undefined;
  const version = value.tag.slice(5);
  const base = repo + "/releases/download/" + value.tag + "/actdsh-";
  const valid = (file: Archive, name: string) => file?.url === base + name && /^sha256:[a-f0-9]{64}$/.test(file.digest);
  if (!valid(value.windows, "win-x64-" + version + ".zip") ||
      !valid(value.linux, "linux-x64-" + version + ".tar.gz")) return undefined;
  return value;
}

async function load(): Promise<Snapshot | null> {
  try {
    const response = await fetch(snapshotUrl, { cache: "no-cache", signal: AbortSignal.timeout(10000) });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.schema === 1 && Array.isArray(data.probes) && Number.isFinite(Date.parse(data.generatedAt))
      ? data : null;
  } catch {
    return null;
  }
}

export const snapshot = await load();
export const timeline = snapshot?.probes ?? [];
export const probe = timeline[0];
export const published = snapshot?.published;
export const community = communityChannel(snapshot?.community);

export function statusOf(target: Reading | null | undefined): StatusLevel {
  if (target === null) return "down";
  if (target?.lag == null) return "unknown";
  return target.lag === 0 ? "up" : "degraded";
}

export const channels = [
  { id: "win-x64", label: "Windows x64" },
  { id: "mac-arm64", label: "macOS arm64" },
  { id: "mac-x64", label: "macOS x64" },
].map((channel) => {
  const target = probe?.targets?.[channel.id];
  return { ...channel, target, status: statusOf(target) };
});

export type Channel = typeof channels[number];

export const isStale = (iso: string) => Date.now() - Date.parse(iso) > 48 * 3600_000;
export function conclusionLabel(result?: string) {
  switch (result) {
    case "success": return "通过";
    case "failure": return "失败";
    case "timed_out": return "超时";
    case "cancelled": return "已取消";
    case "skipped": return "未执行";
    default: return "未知";
  }
}
