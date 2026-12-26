import { isStale, repo, snapshot, snapshotUrl } from "@/data/verification";
import { formatDateTime } from "@/lib/status";

const rows = [
  ["通道探针", repo + "/actions/workflows/probe-official-desktop.yml", "最近 10 次已完成的探针。失败或缺失的快照保留空缺。"],
  ["上游版本", "https://github.com/deepseek-ai/deepseek-harness/releases", "按观测时已公布的 dsh 版本计算差距，含预发布。最近 100 条记录内无法匹配时标为未知。"],
  ["发布任务", repo + "/actions/workflows/release-desktop.yml", "发布任务与已发布版本分别记录。任务通过时可能没有新版本。"],
  ["发行记录", repo + "/releases", "从发布说明核对官方 sha512 前缀，从各平台附件读取实装清单。"],
  ["社区推荐", repo + "/releases", "通过双平台验收、升级回滚和历史资料迁移检查后自动推荐，保留上游版本标记。"],
];

export function TransparencyTable() {
  return (
    <section aria-label="数据来源" className="flex flex-col gap-4">
      <h2 className="text-base font-medium text-muted-foreground">数据来源</h2>
      <dl className="divide-y divide-border rounded-2xl bg-card px-5 text-sm ring-1 ring-foreground/10">
        {rows.map(([item, url, note]) => (
          <div key={item} className="flex gap-4 py-3">
            <dt className="shrink-0"><a href={url} className="underline underline-offset-4">{item}</a></dt>
            <dd className="text-muted-foreground">{note}</dd>
          </div>
        ))}
      </dl>
      {snapshot && <p className="text-xs text-muted-foreground">
        <a className="underline underline-offset-4" href={snapshotUrl}>快照 JSON</a> · 生成于 {formatDateTime(snapshot.generatedAt)}
        {isStale(snapshot.generatedAt) && " · 页面数据已超过 48 小时"}
      </p>}
    </section>
  );
}
