# oc-webui 项目约定

## 构建、验证与部署（必须遵守）

本应用为纯前端静态部署（Vite + Vue 3 + vitest），**源码改动不会自动反映到线上**。任何源码/UI 改动完成后必须依次执行：

```bash
pnpm test     # vitest run 全量测试必须全绿
pnpm build    # vue-tsc -b + vite build → dist/
```

- `pnpm build` 完成即视为部署完成：tailnet 入口（tailscale serve）与 LAN 入口（`/var/www/oc-webui` → `dist/` 符号链接集）都直接消费 `dist/`，双入口即时生效，**不要 rsync**（已废弃，rsync 会破坏符号链接）。
- 若 `/var/www/oc-webui` 下的 `index.html`/`assets`/`favicon.svg`/`icons.svg` 不是符号链接（被实文件覆盖），按 docs/DEPLOYMENT.md §1 重建链接。
- 改完不 build 让用户验证 = 无效交付（用户看到的是旧构建）。部署细节、验收清单、回滚见 docs/DEPLOYMENT.md。

## 其他约定

- 测试与构建命令：`pnpm test`（vitest run）、`pnpm build`（vue-tsc -b + vite build）、`pnpm dev`。
- UI 一致性：工具卡统一使用 `src/components/chat/ToolCardShell.vue`；图标尺寸/间距/圆角用 `src/style.css` 的 design tokens（`--icon-*`、`--sp-*`、`--r-*`）。
- 目录 hash 色统一用 `src/composables/useDirectoryColor.ts` 的 `directoryColor()`（16 色 djb2），不引入第二套色板。
- API 客户端 v4-only（`src/api/transport.ts` 固定 `?v=4`，`src/api/bootstrap.ts` 校验服务版本），协议变更需同步 oc-slimapi 仓库。
- 待办管理：未完成/未开始的任务必须记入 todo；完成后立即标记并清理，不得滞留已失效待办。
- Git：remote 名为 `origin`（托管于 vectory：git.vectory.cn，唯一 remote）；release commit 打 `v<major.minor.patch>` tag（与 package.json 一致）。
- 分层规则（F-026）：名义分层「views → features/state → api」中，组件允许按需直连 `src/api/resources` 的读端点（如 DiffTab/FilesTab）——这是规范而非违规。约束边界：组件直连仅限读端点与纯函数工具；写路径/带生命周期的状态（目录数据、消息分页、token 流、catalog）仍必须经 feature controller 或 state。此规则经审计确认为有意决策，不为此重构既有代码。
