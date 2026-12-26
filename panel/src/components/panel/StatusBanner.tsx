import { CheckCircle2, AlertTriangle } from "lucide-react";
import { channels, conclusionLabel, isStale, probe, runUrl, snapshot } from "@/data/verification";
import { formatDateTime } from "@/lib/status";

export function StatusBanner() {
  const reachable = channels.filter((c) => c.target).length;
  const degraded = channels.filter((c) => c.status === "degraded").length;
  const stale = probe?.observedAt && isStale(probe.observedAt);
  const allUp = !stale && channels.every((c) => c.status === "up");
  const headline = !snapshot ? "校验快照暂不可用"
    : !probe ? "探针记录缺失"
    : probe.conclusion !== "success" ? "最近一次探针" + conclusionLabel(probe.conclusion)
    : !probe.observedAt ? "本轮快照缺失"
    : stale ? "通道快照已超过 48 小时"
    : allUp ? "全部通道与上游一致"
    : degraded ? "存在版本漂移" : "部分通道待核对";

  return (
    <section
      aria-label="整体状态"
      className="flex flex-col gap-4 rounded-2xl bg-card p-6 ring-1 ring-foreground/10 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        {allUp
          ? <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-status-up-ink" aria-hidden />
          : <AlertTriangle className="mt-0.5 size-6 shrink-0 text-status-degraded-ink" aria-hidden />}
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">{headline}</h1>
          <p className="text-sm text-muted-foreground">
            {probe?.observedAt
              ? `观测时 ${reachable}/${channels.length} 通道可达 · 上游 ${probe.upstream ?? "未知"}`
              : "请查看探针运行记录，当前无法确认通道状态。"}
          </p>
        </div>
      </div>
      {probe && (
        <div className="flex flex-col items-start gap-1.5 text-xs text-muted-foreground sm:items-end">
          <a className="font-mono hover:underline" href={runUrl(probe.id)}>探针 run {probe.id}</a>
          <span>{probe.observedAt ? "观测" : "结束"}于 {formatDateTime(probe.observedAt ?? probe.completed)}</span>
        </div>
      )}
    </section>
  );
}
