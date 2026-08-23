# oc-webui

[oc-slimapi](https://git.vectory.cn:18443/mfreceiver/oc-slimapi) 的 Web 前端——通过 tailscale serve 在私有 tailnet 内访问 opencode 会话，零本地安装、零证书导入、slimapi 零改动。

- **入口**：`https://mar-ubuntu.taild4b3b5.ts.net/`（需已加入 tailnet 的设备）
- **状态**：v4-only 生产运行中（M0–M4 历史阶段见 docs/HANDOFF.md；当前版本见 CHANGELOG）

## 功能

- **会话浏览**：多目录切换、全局会话列表（搜索/状态徽标）、消息骨架分页加载、单条消息全文展开
- **增量同步**：SSE 控制面（digest 驱动列表/状态刷新）+ token 流（生成中逐 part 流式渲染，Last-Event-ID 断线续传；resync 分档恢复——连续性断裂权威重拉、token 内存超限主动重连）
- **写路径**：发送消息（prompt_async）、中止生成（abort）、question/permission 卡片应答、`/command` 自动补全
- **agent/command 选择器**：按目录加载 catalog；command 仅文本预填（不执行）
- **渲染**：markdown 安全渲染（四层防线：html 转义/禁 image/链接白名单/DOMPurify 终检）+ shiki 双主题代码高亮
- **能力协商（v4-only）**：启动门闩（wire 4 + globalSessions）+ readiness 十项能力串分类（C-033 七矛盾 fail-close）+ expand 能力探测（`capabilities["3"].expand`；不可用时确定性 UI 降级）
- **省流**：merged 首屏（服务端内联展开 placeholder）、ETag/304 复用、catalog 骨架投影

## 技术栈

Vue 3（组合式 API）+ TypeScript + Vite + vue-router（Hash 模式）+ vitest。无 UI 组件库、无全局状态库。

## 快速开始

```bash
pnpm install
pnpm dev        # http://localhost:5173（dev proxy 转发 API 到生产 tailnet origin）
pnpm test       # vitest run（1481 tests / 75 files，2026-08 实测）
pnpm build      # vue-tsc -b + vite build → dist/（主分块约 1177 kB / gzip 约 273 kB）
```

要求：Node ≥ 24、pnpm ≥ 11（开发机实际：node v24.13.0 / pnpm 11.21.0）。

## 目录结构

```
src/
  api/         # slimapi 客户端（endpoints/protocol/health/readiness/errorCopy/etagCache/client）
  composables/ # useDirectories / useMessages / useTokenStream / usePendingCards /
               # useCatalogs / useRecentSessions / useModelCatalog / ...
  components/  # chat/（ChatView / ChatMessageList / ChatComposer / PartCards ...）
               # panes/（LeftPane / RightPane / DiffTab / FilesTab / ContextTab ...）
               # QuestionCard / PermissionCard / ExpandCard
  views/       # MainShell（启动状态机+协商门闩+SSE 接线）
  markdown/    # 安全渲染器（renderer.ts）+ codeCopy
  sse/         # SSE 解析器（parse.ts）+ 控制面/token 连接（connect.ts / replay.ts）
```

### 分层规则（F-026 成文，2026-08-21）

名义分层「views → composables → api」中，**组件允许按需直连 api 层的读端点**（如 ChatView/DiffTab/FilesTab/ExpandCard/FolderPickerDialog/RecentSessionsSection/FilePreview/LinkProjectDialog/ContextTab 直接 import `src/api/endpoints`）——这是**规范而非违规**：读端点本身已内聚 ETag/缓存/错误映射，为每次读取包一层 composable 只会增加无状态转发。约束边界：组件直连仅限**读**端点与纯函数工具；**写路径/带生命周期的状态**（目录数据、消息分页、token 流、catalog）仍必须经 composable。此规则经审计确认为有意决策（register F-026），不为此重构既有代码。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | 部署与运维（serve 配置、发布流程、验收清单、故障排查） |
| [docs/HANDOFF.md](docs/HANDOFF.md) | 开发交接（决策记录 D1–D12、源码级事实、M0–M4 执行与评审记录；历史快照） |
| [docs/archive/v4-pending.md](docs/archive/v4-pending.md) | v4 契约消费台账（修订跟踪/基址探测/退役项销账） |
| [docs/archive/mvp-plan.md](docs/archive/mvp-plan.md) | MVP 方案（架构 E3、风险表 R1–R10；历史文档） |
