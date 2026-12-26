import { parseVersion } from './version-line.mjs';

export function releaseAssets(tag) {
  const version = tag.slice(5);
  if (!tag.startsWith('dsh-v') || !parseVersion(version)) throw new Error('无效的发布标签');
  return [
    'actdsh-win-x64-' + version + '.zip',
    'actdsh-linux-x64-' + version + '.tar.gz',
    'upstream-versions-windows-x64.json',
    'upstream-versions-linux-x64.json',
  ];
}

export function verifyPublication(release, tag, digests = {}) {
  if (release.tag_name !== tag || release.draft || !release.published_at) throw new Error('未找到公开发布 ' + tag);
  for (const name of releaseAssets(tag)) {
    const asset = release.assets.find((item) => item.name === name);
    if (asset?.state !== 'uploaded' || !(asset.size > 0) || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
      || (digests[name] && digests[name] !== asset.digest)) {
      throw new Error('发布资产缺失或摘要不符 ' + name);
    }
  }
}
