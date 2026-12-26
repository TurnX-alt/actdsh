import { releaseAssets } from './release-assets.mjs';

export function fixtureRelease(version = '0.4.0-alpha.2') {
  const tag = 'dsh-v' + version;
  return {
    id: 7, tag_name: tag, draft: false, prerelease: version.includes('-'),
    published_at: '2026-12-26T10:23:06Z', body: '发行说明',
    assets: releaseAssets(tag).map((name, i) => ({
      id: i + 10, name, state: 'uploaded', size: 70 + i, digest: 'sha256:' + String(i).repeat(64),
      browser_download_url: 'https://github.com/TurnX-alt/actdsh/releases/download/' + tag + '/' + name,
    })),
  };
}
