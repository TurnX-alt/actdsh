import { createHash } from 'node:crypto';
import { releaseAssets, verifyPublication } from './release-assets.mjs';
import { compareVersions, parseVersion } from './version-line.mjs';

const repo = 'https://github.com/TurnX-alt/actdsh';
const heading = '## actdsh 社区稳定版';

function record(release, runId) {
  const tag = release.tag_name;
  if (!Number.isSafeInteger(runId) || runId < 1 || !Number.isSafeInteger(release.id) || release.id < 1 ||
    release.draft !== false || !Number.isFinite(Date.parse(release.published_at)) || typeof release.prerelease !== 'boolean') {
    throw new Error('社区稳定版发行记录不完整');
  }
  verifyPublication(release, tag);
  const assets = releaseAssets(tag).map(name => {
    const files = release.assets.filter(item => item.name === name);
    const url = repo + '/releases/download/' + tag + '/' + name;
    const [file] = files;
    if (files.length !== 1 || file.browser_download_url !== url || !Number.isSafeInteger(file.id) || file.id < 1 ||
      !Number.isSafeInteger(file.size) || file.size > 2 ** 31) throw new Error('社区稳定版附件不匹配 ' + name);
    return { id: file.id, url, digest: file.digest, size: file.size };
  });
  const prerelease = release.prerelease || !!parseVersion(tag.slice(5)).pre;
  const identity = [release.id, tag, release.prerelease, assets, runId];
  const fingerprint = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  const origin = prerelease ? '上游仍为预发布版' : '上游为正式版';
  const header = [
    heading,
    origin + '。此版本通过了 actdsh 的[双平台与历史迁移验收](' + repo + '/actions/runs/' + runId + ')。',
    'Windows 旧版用户请先备份，再按[受保护换版说明](' + repo + '#windows-跨版本保留两份资料)升级。直接共用资料目录可能使旧版无法读取工作区。',
    '<!-- actdsh-community-v1 ' + runId + ' ' + fingerprint + ' -->',
  ].join('\n\n');
  return { header, entry: { tag, prerelease, runId, windows: assets[0], linux: assets[1] } };
}

export function promotionBody(release, runId) {
  const previous = communityRelease([release]);
  if (previous) return release.body;
  const { header } = record(release, runId);
  return header + '\n\n' + (release.body ?? '');
}

export function communityRelease(releases) {
  let best = null;
  for (const release of releases) {
    const body = release.body?.replaceAll('\r\n', '\n') ?? '';
    if (release.draft || !body.startsWith(heading)) continue;
    const marker = body.match(/^<!-- actdsh-community-v1 (\d+) [a-f0-9]{64} -->$/m);
    if (!marker) throw new Error('社区稳定版缺少验收记录');
    const { header, entry } = record(release, Number(marker[1]));
    if (!body.startsWith(header + '\n\n')) throw new Error('社区稳定版与已验收的附件不一致');
    if (!best || compareVersions(entry.tag.slice(5), best.tag.slice(5)) > 0) best = entry;
  }
  return best;
}

export async function findCommunity(readPage) {
  let latest = null;
  for (let page = 1; ; page++) {
    const list = await readPage(page);
    if (!Array.isArray(list)) throw new Error('无法取得发行列表');
    const item = communityRelease(list);
    if (item && (!latest || compareVersions(item.tag.slice(5), latest.tag.slice(5)) > 0)) latest = item;
    if (list.length < 100) return latest;
  }
}
