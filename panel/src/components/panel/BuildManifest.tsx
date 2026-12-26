import { Lock, Package } from "lucide-react";
import { published, repo } from "@/data/verification";
import { Separator } from "@/components/ui/separator";

export function BuildManifest() {
  const tag = published?.tag;
  return (
    <section aria-label="构建清单" className="flex flex-col gap-4">
      <h2 className="text-base font-medium text-muted-foreground">构建依赖清单</h2>
      {!published?.packages.length && <p>暂无可核对的构建清单。</p>}
      {published?.packages.map(({ platform, manifest }) => {
        const label = platform === "windows" ? "Windows x64" : "Linux x64";
        if (!manifest) return <p key={platform} className="text-status-down-ink">{label} 清单缺失或与发行版本不符。</p>;
        const independent = Object.entries(manifest.independent);
        return (
          <div key={platform} className="flex flex-col gap-5 rounded-2xl bg-card p-5 ring-1 ring-foreground/10">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="flex items-center gap-2 font-medium">
                <Lock className="size-4" aria-hidden />{manifest.pinnedCount} 个依赖锁定 {tag}
              </span>
              <a href={repo + "/releases/download/" + tag + "/" + manifest.name}
                className="text-sm underline underline-offset-4">{label} 清单</a>
            </div>
            <Separator />
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Package className="size-4 text-muted-foreground" aria-hidden />
                独立版本线 · {independent.length} 个
              </div>
              <ul className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
                {independent.map(([name, version]) => (
                  <li key={name} className="flex items-baseline justify-between gap-2 font-mono text-xs">
                    <span className="break-all" title={name}>{name.replace(/^@deepseek-ai\//, "")}</span>
                    <span className="shrink-0 text-muted-foreground">{version}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        );
      })}
    </section>
  );
}
