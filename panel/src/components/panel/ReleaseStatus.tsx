import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock3 } from "lucide-react";
import { conclusionLabel, isStale, published, repo, runUrl, snapshot } from "@/data/verification";
import { formatDateTime } from "@/lib/status";

export function ReleaseStatus() {
  const latest = snapshot?.latest;
  const tag = published?.tag;
  const failed = latest?.conclusion === "failure" || latest?.gate === "failure";
  const idle = latest?.conclusion === "success" && latest.release === "skipped";
  const verified = latest?.conclusion === "success" && latest.release === "success"
    && latest.id === published?.run?.id && latest.gate === "success";
  const Icon = failed ? AlertTriangle : verified ? CheckCircle2 : Clock3;
  const status = idle ? "本轮未发布" : verified ? "本轮已发布"
    : failed && latest?.failedStages?.length ? latest.failedStages.join("、") + "失败"
    : "任务" + conclusionLabel(latest?.conclusion);

  return (
    <section aria-label="桌面版发布" className="flex flex-col gap-4">
      <h2 className="text-base font-medium text-muted-foreground">桌面版发布</h2>
      <div className="grid gap-5 rounded-2xl bg-card p-5 ring-1 ring-foreground/10 sm:grid-cols-2">
        <div className="flex flex-col items-start gap-2">
          <span className={`flex items-center gap-2 font-medium ${failed ? "text-status-down-ink" : verified ? "text-status-up-ink" : ""}`}>
            <Icon className="size-4" aria-hidden />{status}
          </span>
          {latest && <>
            <span className="text-sm">本轮 sha512 门禁{conclusionLabel(latest.gate)}</span>
            <a className="text-xs text-muted-foreground underline underline-offset-4" href={runUrl(latest.id)}>
              {formatDateTime(latest.completed)} · run {latest.id}
            </a>
            {isStale(latest.completed) && <span className="text-xs text-status-degraded-ink">发布任务记录已超过 48 小时</span>}
          </>}
        </div>
        <div className="flex flex-col items-start gap-2">
          {!published ? <span>未取得发行记录</span> : <>
            <a className="inline-flex items-center gap-1 font-medium hover:underline" href={repo + "/releases/tag/" + published.tag}>
              {published.tag} <ArrowUpRight className="size-4" aria-hidden />
            </a>
            <span className="text-xs text-muted-foreground">
              最近{published.prerelease ? "预发布" : "正式发布"} · {formatDateTime(published.publishedAt)}
            </span>
            {published.packages.map(({ file }) => (
              <a key={file} className="break-all font-mono text-xs underline underline-offset-4"
                href={repo + "/releases/download/" + tag + "/" + file}>{file}</a>
            ))}
            {!published.packages.length && <span className="text-sm text-status-down-ink">缺少可下载的桌面包</span>}
          </>}
        </div>
      </div>
    </section>
  );
}
