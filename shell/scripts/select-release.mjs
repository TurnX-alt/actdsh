import { appendFileSync } from 'node:fs';
import { parseVersion } from './lib/version-line.mjs';

const forced = process.env.FORCED_TAG;
const upstream = 'deepseek-ai/deepseek-harness';
const repo = process.env.GITHUB_REPOSITORY;
const github = process.env.GH_TOKEN ? { authorization: 'Bearer ' + process.env.GH_TOKEN } : {};
const api = 'https://api.github.com/repos/';

async function get(url, headers, missing = false) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (missing && response.status === 404) return null;
  if (!response.ok) throw new Error('HTTP ' + response.status + ' · ' + url);
  return response.json();
}

if (forced && (!forced.startsWith('dsh-v') || !parseVersion(forced.slice(5)))) throw new Error('指定标签格式错误');
const releases = forced ? [await get(api + upstream + '/releases/tags/' + forced, github)]
  : await get(api + upstream + '/releases?per_page=30', github);
if (!releases.some((r) => !r.draft && r.tag_name.startsWith('dsh-v'))) throw new Error('上游发布列表为空');
let selected;
for (const release of releases.filter((r) => !r.draft && r.tag_name.startsWith('dsh-v')).slice(0, 10)) {
  const tag = release.tag_name;
  const version = tag.slice(5);
  if (!parseVersion(version) || typeof release.prerelease !== 'boolean') throw new Error('上游版本信息不完整');
  if (await get(api + repo + '/releases/tags/' + tag, github, true)) {
    if (forced) throw new Error('指定版本已存在，禁止覆盖');
    break;
  }
  const pkg = await get('https://registry.npmjs.org/@deepseek-ai%2fdsh/' + version, {}, true);
  if (!pkg) continue;
  if (pkg.version !== version || pkg.name !== '@deepseek-ai/dsh') throw new Error('npm 元数据与版本不符');
  selected = { tag, version, prerelease: release.prerelease || Boolean(parseVersion(version).pre) };
  break;
}
if (selected) {
  console.log('检测到可构建的上游标签 ' + selected.tag);
  for (const [key, value] of Object.entries(selected)) appendFileSync(process.env.GITHUB_OUTPUT, key + '=' + value + '\n');
} else if (forced) {
  throw new Error('指定标签尚无对应的上游版本或 npm 包');
} else {
  console.log('本轮无可构建的新版本');
}
