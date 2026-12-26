# actdsh 便携版与发行校验

**[打开独立校验面板](https://turnx-alt.github.io/actdsh/)** · [下载 Windows 和 Linux 便携包](https://github.com/TurnX-alt/actdsh/releases) · [查看发布记录](https://github.com/TurnX-alt/actdsh/actions/workflows/release-desktop.yml)

actdsh 将上游 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）打包成第三方桌面应用，自带 Node.js 和插件管理所需的 pnpm。校验面板可查看官方通道的版本差距、最近一次发布任务的结果，以及可下载版本的构建清单。

## <img src="assets/icons/download-light.svg#gh-light-mode-only" alt="" width="16" height="16" /><img src="assets/icons/download-dark.svg#gh-dark-mode-only" alt="" width="16" height="16" /> 下载与启动

优先从[校验面板的社区稳定版](https://turnx-alt.github.io/actdsh/#community)选择平台，核对版本和 SHA-256。也可以在 [Releases](https://github.com/TurnX-alt/actdsh/releases) 的 **Assets** 中手动选择其他版本。

**社区稳定版**由 actdsh 根据托管验收结果自动推荐。Windows 和 Linux 成品启动、官方安装器复核、Windows 历史数据迁移、原生菜单升级与回滚、面板检查都通过，且发行附件与验收时一致，版本才会入选。未通过的新版不会替换上一份有效推荐。上游仍可能将入选版本标为 **Pre-release**。仅接受上游正式版时，请检查上游发布标记及版本号。

| 平台 | 下载文件 | 启动方式 |
| --- | --- | --- |
| Windows x64 | `actdsh-win-x64-<版本>.zip` | 完整解压到单独的文件夹，双击 `actdsh.exe` |
| Linux x64 | `actdsh-linux-x64-<版本>.tar.gz` | 在图形桌面中解压，进入 `actdsh` 目录，运行 `./actdsh` |
| macOS | [上游官方下载页](https://www.deepseek.com/harness/) | 按官方说明安装，actdsh 不再发布 macOS 包 |

启动前可用 Windows PowerShell 的 `Get-FileHash -Algorithm SHA256` 或 Linux 的 `sha256sum` 计算下载文件的摘要，与该版本发布说明中同名文件的 **SHA-256** 逐位核对。如果不一致，请勿运行。

**Ubuntu 的沙箱权限**。如果系统[限制非特权用户命名空间](https://documentation.ubuntu.com/release-notes/24.04/)，请让管理员将解压后的目录安装到 `/opt/actdsh`，并将目录和内容的所有者设为 root。将包内的 `actdsh.apparmor` 安装到 `/etc/apparmor.d/actdsh`，用 `apparmor_parser -r /etc/apparmor.d/actdsh` 加载配置。该配置只匹配 `/opt/actdsh/actdsh`。完成后以普通用户身份启动应用。

## <img src="assets/icons/circle-help-light.svg#gh-light-mode-only" alt="" width="16" height="16" /><img src="assets/icons/circle-help-dark.svg#gh-dark-mode-only" alt="" width="16" height="16" /> 更新与回滚

切换版本前请保存工作并备份用户数据。配置、会话、技能和插件默认存放在当前用户的 `.dsh` 目录，Windows 为 `%USERPROFILE%\.dsh`，Linux 为 `~/.dsh`。直接打开程序时，同一用户的多个版本共用这些数据。菜单回滚只切换程序，无法撤销新版对数据的修改。

### Windows 跨版本保留两份资料

**从早期版本升级时，请在首次启动新版之前选择受保护换版。** 新版会改写工作区与会话格式。直接共用 `.dsh` 时，回到部分旧版会发生工作区加载失败或会话关联丢失。已经被新版改写的资料需要从原有备份恢复。

1. 保留旧版目录，下载、核对并解压新版。完全退出桌面端和 dsh 服务，另行备份 `.dsh`。确保有足够空间保存两份资料。两份都含有私人数据和凭据，请勿上传。
2. 下载[受保护换版脚本](./tools/portable-switch.mjs)，保存在两个版本目录旁边。在该目录打开 PowerShell，将下面两个文件夹名换成实际名称。首次运行 `upgrade`，用新版自带的 Node.js 启动脚本。

```powershell
$old = (Resolve-Path '.\actdsh-old').Path
$new = (Resolve-Path '.\actdsh-new').Path
$node = Join-Path $new 'resources\dsh\runtime\node\node.exe'
& $node .\portable-switch.mjs upgrade $old $new
```

3. 新版使用原目录旁的 `.actdsh-旧版本号-to-新版本号\.dsh` 副本。关闭应用后，用同样的参数把 `upgrade` 换成 `rollback`，即可从原目录打开旧资料。换成 `resume` 会重新进入新版，保留新版新增的会话、凭据和插件设置。两个目录之后各自保存修改，不会相互合并。
4. 后续继续使用这一入口。直接双击新版 EXE 会使用默认资料目录。最早的 `0.1.0-rc.7` 在原桌面壳中启动失败，受保护入口改用该 ZIP 自带的 dsh Web 服务。使用结束后在终端按 Ctrl+C 停止。

此入口需要原资料目录名为 `.dsh`。已有副本时不会重复复制。旧版为随包依赖生成的目录索引留在旧版，其他指向资料以外的链接会中止换版。使用本地开发插件时，请先从完整安装包安装插件。

### Windows 版本菜单

从 `dsh-v0.4.0-alpha.2` 起提供此菜单。更早的发行包需要先手动更新。选择更新时请保持网络连接，若下载中断，原版仍可继续使用。

1. 在菜单栏打开 **版本**。选择 **检查正式版更新…**，仅查找发布标记为正式版且版本号不含预发布后缀的更新。要接收 alpha、rc 等版本，选择 **检查更新（含预发布版）…**。安装的版本如有 **检查社区稳定版更新…**，可单独查询社区推荐。它会显示上游发布状态，只提供比当前版本新的推荐包。`0.4.0-alpha.2` 的原始 ZIP 尚无此项，可从面板下载。
2. 确认目标版本，选择 **下载并校验**。应用核对下载来源、大小、SHA-256 和包内 dsh 版本，将新版放在原文件夹旁的 `actdsh-<版本>` 目录。父目录须可写，已有同名目录时不会覆盖。
3. 选择 **重启并切换**。记下提示中的新路径，后续从新目录启动。指向旧目录的快捷方式仍会打开旧版。
4. 仅需切换程序且已确认数据格式兼容时，在新版的 **版本** 菜单中选择 **回滚到上一版…** 并确认重启。请保留原目录的名称和位置。旧版主程序或应用归档的指纹发生变化时，回滚会中止。

### 手动更新

Linux 或没有 **版本** 菜单的 Windows 旧版可从 Releases 下载新版，解压到另一目录。退出当前版本，再启动新目录中的程序。手动解压不会创建菜单回滚记录，保留的旧目录可用于手动切回。

### 跨版本验证

[Windows 换版检查](.github/workflows/ci.yml)分两条路径，结果见对应 PR 的检查记录。

- [历史发行包](e2e/migration/history.json)按版本线、会话格式和存储变化选取。先验证两个 Windows ZIP 的 SHA-256，再用隔离目录启动旧版、用受保护入口切到候选版、回到旧版、再打开新版。检查原会话和工作区、合成凭据的本机鉴权、用户插件实际加载和设置、技能文件与正常退出。原本没有插件管理页的早期版本通过插件实际执行来核对。
- 菜单升级使用当前桌面壳和上游 `0.4.0-alpha.1` 构建仅供测试的起点包，目标是从 GitHub 下载的实际发行包。检查覆盖下载前取消、确认升级、从新版回滚，以及应用版本、进程切换和隔离用户目录中的技能文件与用户标识。

如需复核，请在独立 Windows 测试账户中按[面板测试说明](panel/README.md#检查构建产物)安装浏览器测试依赖。运行 `node e2e/verify-releases.mjs` 可下载并验证两份公开发行包。验证菜单时，对上述起点包运行 `node shell/scripts/verify-desktop.mjs <成品目录> --upgrade`，目录须同时包含 ZIP 和 Windows 构建清单。本地运行时跟随提示操作版本菜单，托管 Windows 任务会自动操作。

## <img src="assets/icons/shield-check-light.svg#gh-light-mode-only" alt="" width="16" height="16" /><img src="assets/icons/shield-check-dark.svg#gh-dark-mode-only" alt="" width="16" height="16" /> 如何核对发行记录

[校验面板](https://turnx-alt.github.io/actdsh/) 分开展示社区推荐、最近一次任务和最近可下载的版本。任务失败或本轮没有新版本时，旧版仍可下载。请对照两处时间和版本号。

| 面板项目 | 证据与范围 |
| --- | --- |
| 官方分发通道 | [每日探针](https://github.com/TurnX-alt/actdsh/actions/workflows/probe-official-desktop.yml) 记录官方 Windows 和 macOS 通道的可达性、版本及发布时间。版本漂移记录展示最近至多 10 轮观测 |
| 桌面版发布 | 可查看构建、启动验证、官方产物复核和发布各阶段的结果，以及可下载的压缩包 |
| SHA-512 复核 | 创建 Release 前下载当时的官方 Windows x64 安装器，核对大小和 SHA-512。与官方通道声明不符时停止发布 |
| 构建依赖清单 | 各平台的 `upstream-versions-*.json` 记录包内锁定的 dsh 家族版本和独立版本线，供下载核对 |

例如，[dsh-v0.4.0-alpha.2](https://github.com/TurnX-alt/actdsh/releases/tag/dsh-v0.4.0-alpha.2) 的[发布任务](https://github.com/TurnX-alt/actdsh/actions/runs/51934331150) 解压并启动了两个平台的便携包，验证了会话界面、插件搜索及 pnpm。当时复核的官方 Windows 安装器版本是 `0.3.0-rc.5`。该安装器的 SHA-512 不能用于校验便携包。依赖清单也不保证重新构建后每个字节都相同。

主分支的官方通道探针或桌面版发布任务完成后，[Pages](https://github.com/TurnX-alt/actdsh/actions/workflows/pages.yml) 会自动重建面板。页面显示[上一次部署的快照](https://turnx-alt.github.io/actdsh/verification.json)及观测时间。通道快照超过 48 小时后，页面会提示过期。

## <img src="assets/icons/scale-light.svg#gh-light-mode-only" alt="" width="16" height="16" /><img src="assets/icons/scale-dark.svg#gh-dark-mode-only" alt="" width="16" height="16" /> 许可与反馈

- 本仓库的打包脚本和桌面壳采用 [MIT 许可](./LICENSE)。打包、更新或面板问题请提交到 [actdsh Issues](https://github.com/TurnX-alt/actdsh/issues)。
- dsh 本体 © deepseek-ai，采用 [MIT 许可](https://github.com/deepseek-ai/deepseek-harness/blob/master/LICENSE)。actdsh 与 deepseek-ai 无隶属关系。dsh 功能问题请反馈至[上游仓库](https://github.com/deepseek-ai/deepseek-harness/issues)。
- 文档功能图标取自 [lucide](https://lucide.dev)（ISC 许可），经 [Iconify](https://iconify.design/) 引入。平台品牌标取自 [LobeHub Icons](https://lobehub.com/icons)（MIT 许可）。本仓库派生了浅色和深色版本。图标仅作标识，不代表品牌背书，相关商标归各自所有者。

## English summary

actdsh packages DeepSeek Harness for Windows x64 and Linux x64. Download the ZIP or tar.gz from [Releases](https://github.com/TurnX-alt/actdsh/releases) and check its SHA-256 before launching. On macOS, use the [official desktop app](https://www.deepseek.com/harness/).

The community recommendation is independent of upstream release status and may still carry a pre-release label. For upgrades from older Windows versions, use the [protected switcher](./tools/portable-switch.mjs) before opening the new app. It keeps the original profile and a separate upgraded copy. A normal application rollback does not restore a migrated profile. The [verification panel](https://turnx-alt.github.io/actdsh/) links to build manifests, channel history and the SHA-512 check of the official Windows installer.
