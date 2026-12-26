# actdsh 校验面板

[公开面板](https://turnx-alt.github.io/actdsh/) 从静态 [verification.json](https://turnx-alt.github.io/actdsh/verification.json) 读取官方通道观测、发布任务结果和发行附件信息。社区推荐、最近发布任务和可下载的最新版分别显示。社区推荐来自已通过验收的发行说明，快照会复核附件身份与摘要。没有推荐时显示“暂无社区稳定版”，无法核实时隐藏下载入口并说明状态。

## 生成快照并预览

以下命令均在仓库根目录执行。使用 Node.js 24 的最新补丁版或 Node.js 26、npm、pnpm 10 和已登录的 GitHub CLI。生成快照需要读取公开发行记录、工作流和探针附件。

```sh
gh auth status
pnpm --dir panel install --frozen-lockfile
pnpm --dir panel test
pnpm --dir panel snapshot
pnpm --dir panel build
pnpm --dir panel preview
```

打开终端显示的 `/actdsh/` 地址。开发时可改用 `pnpm --dir panel dev`。按 Ctrl+C 退出。

快照生成在 `panel/public/verification.json`，不提交到 Git。构建时 Vite 将它复制到 `panel/dist/`。要更新本地预览的数据，重新执行 `snapshot` 和 `build`。未取得任何可核对记录时，快照生成会失败。

## 检查构建产物

先完成上面的构建，再运行浏览器测试。测试会自行启动并关闭预览服务，检查版本筛选、窄屏显示、下载链接、发布记录和复核结果。

```sh
npm ci --prefix e2e --ignore-scripts --no-audit --no-fund
npm --prefix e2e run browser
npm --prefix e2e run panel
```

[Pages 工作流](../.github/workflows/pages.yml) 在主分支的官方通道探针或桌面版发布任务完成后重建快照。构建和浏览器检查通过后才会部署。线上内容以[最近成功的部署](https://github.com/TurnX-alt/actdsh/actions/workflows/pages.yml)为准。
