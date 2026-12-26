import { AlertTriangle, ShieldCheck, ArrowUpRight } from "lucide-react";
import { published, runUrl } from "@/data/verification";
import { formatDateTime } from "@/lib/status";
import { Button } from "@/components/ui/button";

export function Sha512Gate() {
  const run = published?.run;
  const official = run?.official;
  const Icon = official ? ShieldCheck : AlertTriangle;
  return (
    <section aria-label="sha512 门禁" className="flex flex-col gap-4">
      <h2 className="text-base font-medium text-muted-foreground">sha512 字节门禁</h2>
      <div className="flex flex-col items-start gap-4 rounded-2xl bg-card p-5 ring-1 ring-foreground/10">
        <div className="flex items-center gap-2">
          <Icon className={`size-5 ${official ? "text-status-up-ink" : "text-status-down-ink"}`} aria-hidden />
          <span className="text-base font-medium">
            {official ? `${published?.tag} 发布时复核通过` : "无法核对已发布版本的门禁记录"}
          </span>
        </div>
        {official && run && (
          <dl className="grid w-full gap-3 sm:grid-cols-3">
            {[
              [run.verifiedAt ? "复核时间" : "任务结束时间", formatDateTime(run.verifiedAt ?? run.completed)],
              ["官方 Windows x64", official.version],
              ["sha512 前缀", official.prefix + "…"],
            ].map(([label, text]) => (
              <div className="flex flex-col gap-1" key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="font-mono text-sm">{text}</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="text-xs text-muted-foreground">门禁核对当时官方安装包的实际字节和通道声明。便携包及此后发布的官方版本需单独核对。</p>
        {run && <Button asChild variant="default" className="rounded-full">
          <a href={runUrl(run.id)} target="_blank" rel="noreferrer">
            查看校验运行
            <ArrowUpRight className="size-3.5" data-icon="inline-end" aria-hidden />
          </a>
        </Button>}
      </div>
    </section>
  );
}
