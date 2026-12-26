import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

import { releaseAssets, verifyPublication } from './lib/release-assets.mjs';

const { TAG: tag, GITHUB_REPOSITORY: repo, OFFICIAL_SUMMARY: summary, PRERELEASE: preview, GITHUB_SHA: sha } = process.env;
const upstream = 'deepseek-ai/deepseek-harness';
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', timeout: 10 * 60 * 1000 });
const files = releaseAssets(tag);
const digests = {};
const manifests = [];
if (!summary || !['true', 'false'].includes(preview)) throw new Error('缺少官方产物复核结果或版本状态');
for (const file of files) {
  const path = 'dist/' + file;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  digests[file] = 'sha256:' + hash.digest('hex');
  if (file.endsWith('.json')) {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    if (data.tag !== tag.slice(5) || data.pinned?.['@deepseek-ai/dsh'] !== data.tag ||
      Object.keys(data.pinned).length !== data.pinnedCount || Object.values(data.pinned).some((v) => v !== data.tag)) {
      throw new Error('清单与目标版本不符 ' + file);
    }
    const deps = Object.entries(data.independent).map(([name, v]) => name + '@' + v);
    manifests.push('- ' + file + ' · 同版本依赖 ' + data.pinnedCount + ' 个，独立版本线 ' + deps.join('、'));
  }
}
const source = JSON.parse(gh('api', 'repos/' + upstream + '/releases/tags/' + tag));
writeFileSync('notes.md', [
  '对应上游 [' + tag + '](https://github.com/' + upstream + '/releases/tag/' + tag + ')。',
  '## 上游发布说明', source.body || '上游未填写发布说明。',
  '## 安装与运行',
  'Windows x64 解压 zip 后运行 actdsh.exe。Linux x64 解压 tar.gz 后运行 actdsh。macOS 请使用上游桌面版。',
  'Windows 版本菜单提供正式版和含预发布版两种更新检查。新版解压到同级目录，保留旧版以便回滚。请在切换前保存工作。',
  '## 官方桌面版产物复核', '- ' + summary,
  '该核对针对官方 Windows 通道，不代表便携包与官方安装器内容相同。',
  '## 构建版本清单', manifests.join('\n'),
  '## SHA-256', files.map((name) => '- ' + name + ' ' + digests[name].slice(7)).join('\n'),
].join('\n\n'));
gh('release', 'create', tag, '--repo', repo, '--target', sha, '--title', tag, '--notes-file', 'notes.md',
  ...(preview === 'true' ? ['--prerelease'] : []), ...files.map((file) => 'dist/' + file));
for (let i = 0; ; i++) {
  try {
    const release = JSON.parse(gh('api', 'repos/' + repo + '/releases/tags/' + tag));
    verifyPublication(release, tag, digests);
    if (release.prerelease !== (preview === 'true')) throw new Error('发布通道与上游不符');
    console.log('已读回 ' + tag + ' 并核对全部发布附件的 SHA-256');
    break;
  } catch (error) {
    if (i === 2) throw error;
    await wait(5000);
  }
}
