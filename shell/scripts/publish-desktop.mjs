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
  'Ubuntu 若限制非特权用户命名空间，请将解压的 actdsh 目录安装至 /opt/actdsh 并设为 root 所有。由管理员将其中的 actdsh.apparmor 安装至 /etc/apparmor.d/actdsh，并用 apparmor_parser -r /etc/apparmor.d/actdsh 加载，再以普通用户启动。该配置只对指定程序生效。',
  'Windows 可分别检查上游正式版、含预发布版的更新和社区稳定版。菜单回滚只切换程序。请先保存工作并备份资料，从旧版升级时使用[受保护换版入口](https://github.com/TurnX-alt/actdsh#windows-跨版本保留两份资料)。',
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
