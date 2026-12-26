import { parseVersion } from './version-line.mjs';

export function runEvents(source, jobs) {
  const run = {
    workflow: source.name, event: source.event, branch: source.head_branch, conclusion: source.conclusion,
    runId: String(source.id), runUrl: source.html_url, attempt: source.run_attempt, observedAt: source.updated_at,
  };
  if (!jobs.length) throw new Error('无法判断没有任务记录的运行结果');
  if (['failure', 'timed_out', 'startup_failure', 'action_required'].includes(run.conclusion)) {
    const failures = jobs.filter((job) => ['failure', 'timed_out', 'startup_failure'].includes(job.conclusion));
    if (!failures.length) failures.push({ name: '工作流' });
    return failures.map((job) => {
      const failed = job.steps?.find((step) => step.conclusion === 'failure');
      const name = job.name.split(' / ').at(-1);
      const release = name.startsWith('聚合发布 ');
      const excerpt = [
        release ? name : null,
        job.conclusion === 'timed_out' ? '任务超时' : '运行未通过，请查看失败步骤。',
      ].filter(Boolean).join(' · ');
      return { ...run, conclusion: 'failure', job: release ? '聚合发布' : name,
        step: failed?.name ?? '未取得具体步骤', excerpt };
    });
  }
  if (run.conclusion === 'success') {
    const did = (name) => jobs.some((job) => job.steps?.some((step) => step.name === name && step.conclusion === 'success'));
    run.idle = did('上游仍在分批发布');
    if (run.workflow === '桌面版发布') {
      const release = jobs.find((job) => job.name.startsWith('聚合发布 ') && job.conclusion === 'success');
      if (!release) {
        run.idle = true;
      } else {
        const tag = release.name.slice('聚合发布 '.length);
        if (!tag.startsWith('dsh-v') || !parseVersion(tag.slice(5)) ||
          !release.steps?.some((s) => s.name === '创建 release 并一次性挂齐全部产物' && s.conclusion === 'success')) {
          throw new Error('未取得本次发布成功的步骤证据');
        }
        run.publishedTag = tag;
      }
    }
  }
  return [run];
}
