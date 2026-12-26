import { channels, conclusionLabel, runUrl, statusOf, timeline } from "@/data/verification";
import { statusMeta, formatDateTime } from "@/lib/status";

export function DriftTimeline() {
  return (
    <section aria-label="版本漂移时间线" className="flex min-w-0 flex-col gap-4">
      <h2 className="text-base font-medium text-muted-foreground">版本漂移记录</h2>
      {timeline.length === 0 ? <p>暂无可核对的探针记录。</p> : (
        <div className="overflow-x-auto rounded-2xl bg-card px-4 ring-1 ring-foreground/10">
          <table className="w-full text-left text-xs whitespace-nowrap">
            <thead>
              <tr className="text-muted-foreground">
                <th className="py-3 pr-4 font-medium">探针时间</th>
                <th className="pr-4 font-medium">上游</th>
                {channels.map(({ id, label }) => <th key={id} className="pr-4 font-medium">{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {timeline.map((row) => (
                <tr key={row.id} className="border-t border-border font-mono">
                  <td className="py-2.5 pr-4">
                    <a href={runUrl(row.id)} className="underline underline-offset-4">
                      {formatDateTime(row.observedAt ?? row.completed)}
                    </a>
                  </td>
                  {row.observedAt ? (
                    <>
                      <td className="pr-4">{row.upstream ?? "未知"}</td>
                      {channels.map(({ id }) => {
                        const target = row.targets?.[id];
                        const meta = statusMeta[statusOf(target)];
                        return (
                          <td key={id} className={`pr-4 ${meta.text}`}>
                            {target?.version ?? meta.label}
                            {target && target.lag == null && " · 差距未知"}
                          </td>
                        );
                      })}
                    </>
                  ) : (
                    <td colSpan={channels.length + 1} className="text-status-down-ink">
                      {row.conclusion === "success" ? "快照缺失" : "探针" + conclusionLabel(row.conclusion)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
