import { ArrowUpRight, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { community, repo, runUrl } from "@/data/verification";

export function CommunityRelease() {
  return (
    <section id="community" aria-label="社区稳定版" className="flex flex-col gap-4">
      <h2 className="text-base font-medium text-muted-foreground">社区稳定版</h2>
      {!community ? (
        <p className="text-sm text-muted-foreground">
          {community === null ? "暂无社区稳定版" : "暂时无法核实社区稳定版"}
        </p>
      ) : (
        <div className="flex flex-col gap-4 border-b border-border pb-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-col gap-1.5">
              <a className="inline-flex items-center gap-1 break-all font-semibold hover:underline"
                href={repo + "/releases/tag/" + community.tag}>
                {community.tag} <ArrowUpRight className="size-4 shrink-0" aria-hidden />
              </a>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                <span className={community.prerelease ? "text-status-degraded-ink" : "text-muted-foreground"}>
                  {community.prerelease ? "上游预发布版" : "上游正式版"}
                </span>
                <a className="underline underline-offset-4" href={runUrl(community.runId)}>查看验收记录</a>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" size="lg">
                <a href={community.windows.url}><Download aria-hidden />Windows x64 ZIP</a>
              </Button>
              <Button asChild variant="outline" size="lg">
                <a href={community.linux.url}><Download aria-hidden />Linux x64 tar.gz</a>
              </Button>
            </div>
          </div>
          <details className="text-sm text-muted-foreground">
            <summary className="cursor-pointer">核对 SHA-256</summary>
            <dl className="mt-2 grid gap-x-3 gap-y-1 sm:grid-cols-[auto_1fr]">
              <dt>Windows</dt>
              <dd className="break-all font-mono text-xs">{community.windows.digest.slice(7)}</dd>
              <dt>Linux</dt>
              <dd className="break-all font-mono text-xs">{community.linux.digest.slice(7)}</dd>
            </dl>
          </details>
        </div>
      )}
    </section>
  );
}
