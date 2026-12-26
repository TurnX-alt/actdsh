import { ArrowUpRight, CheckCircle2, AlertTriangle } from "lucide-react";
import { probe, runUrl, statusOf, timeline, type Channel } from "@/data/verification";
import { statusMeta, formatDate, formatDateTime } from "@/lib/status";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MicrosoftMark, AppleMark } from "./PlatformMark";

export function ChannelCard({ channel }: { channel: Channel }) {
  const { id, status, target, label } = channel;
  const Platform = id === "win-x64" ? MicrosoftMark : AppleMark;
  const Icon = status === "up" ? CheckCircle2 : AlertTriangle;
  const meta = statusMeta[status];
  const description = status === "degraded" ? `落后 ${target?.lag} 版` : target && status === "unknown" ? "差距未知" : meta.label;
  return (
    <Card className="gap-3">
      <CardHeader className="grid-cols-[1fr_auto]">
        <div className="flex items-center gap-2">
          <Platform className="size-4 text-muted-foreground" />
          <CardTitle>{label}</CardTitle>
        </div>
        <span className={`inline-flex items-center gap-1 text-xs font-medium ${meta.text}`}>
          <Icon className="size-3.5" aria-hidden />
          {description}
        </span>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <span className="font-mono text-base font-medium">{target?.version ?? "—"}</span>
        <div className="flex gap-0.5" role="img" aria-label={`${label} 最近 ${timeline.length} 轮版本状态`}>
          {timeline.toReversed().map((row) => {
            const level = statusOf(row.targets?.[id]);
            return (
              <Tooltip key={row.id}>
                <TooltipTrigger asChild>
                  <span className={`h-7 flex-1 rounded-xs ${statusMeta[level].bar}`} />
                </TooltipTrigger>
                <TooltipContent>{formatDateTime(row.completed)} · {statusMeta[level].label}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
          {target && <span>发布 {formatDate(target.releaseDate)}</span>}
          {probe && <a href={runUrl(probe.id)} target="_blank" rel="noreferrer"
            className="inline-flex items-center gap-0.5 font-mono hover:text-foreground hover:underline">
            run {probe.id}<ArrowUpRight className="size-3" aria-hidden />
          </a>}
        </div>
      </CardContent>
    </Card>
  );
}
