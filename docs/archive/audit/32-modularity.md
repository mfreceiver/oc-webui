# 32-modularity.md — C3 模块化与依赖审计

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/32-modularity.md。

## 1. 分层单向性验证

名义分层 `api ← composables ← components ← views`。实测：

| 边 | 实测 | 判定 |
|---|---|---|
| api 层 import vue | 零（client/health/endpoints/protocol/etagCache/errorCopy 均纯 TS） | ✓ |
| sse 层 import vue | **connect.ts:28**（onScopeDispose/ref——SSE composable 本质） | 可接受（connect 定位即 composable；如需纯净可将其挪 composables/ 或注入生命周期钩子——P3 观察） |
| chat/markdown/utils import vue | blocks.ts 仅 `import type { Component }`（类型级，零运行时耦合） | ✓ |
| components → api 直连 | **9 个组件直接 import api/endpoints 或 api/client**（ExpandCard/FolderPickerDialog/FilesTab/RecentSessionsSection/FilePreview/LinkProjectDialog/DiffTab/ChatView/ContextTab） | **偏差（P3，F-026）**：违反名义单向分层；实际均为「组件内按需拉取」（RecentSessionsSection 懒加载 children、ContextTab 单查 skeleton、DiffTab expand）。两种处置：a) 承认并文档化「组件允许按需直连读端点」为项目分层规则（成本最低）；b) 全部上提到 composable（+~5 个小 composable）。**零依赖约束下建议 a** |
| views → 各层 | ✓ 单向 | ✓ |
| composables → components | 零 ✓ | ✓ |
| api → composables/sse | protocol.ts:612 re-export sse/parse 类型（类型级反向引用，见 §4 循环） | 观察见 §4 |

## 2. composables 相互依赖图（实测）

```
usePendingCards ──→ sidDirectoryCache ←── useRecentSessions ←─┐
useRecentSessions ─→ skeletonFetchCache ←── useSessionList    ├─→ useProjectFavorites(normalizeDirKey)
useSessionList ───→ sidDirectoryCache / useProjectFavorites ──┘
useRightPane ─(type)→ useTokenStream
MainShell 创建顺序：useSessionList → useProjectFavorites → useRecentSessions → usePendingCards → useSessionSubtree
```

与方案线索一致：共享仅两纯缓存（sidDirectoryCache 500 条 FIFO / skeletonFetchCache in-flight 去重）+ normalizeDirKey 工具函数。**无逻辑性耦合、无循环**。✓

## 3. 组件树 props 下传深度

最长链：MainShell(ReadyShell)→LeftPane→RecentSessionsSection→SessionRow：props 15/13/… 层级 4；MainShell→ChatView→ChatMessageList→AssistantMessageRow→PartCards/ExpandCard：层级 5（blocks 数据经 rows 单 prop 打包，实际 drilling 收敛在 ChatView 之上）。判定：drilling 中等严重——ChatView props 19 个（含 q/p 卡片六件套）；q/p 六件套（questions/permissions/pendingKeys/actionErrors/staleNotice+四 emit）是最大 drilling 源。**改进**（零依赖约束内）：provide/inject 卡片上下文（PendingCardContext）可砍 10 props/4 emits；收益集中在 MainShell→ChatView 边。P3 建议。

## 4. 循环依赖检测

- 运行时循环：零（grep import 图）。
- **类型循环 1 处**：protocol.ts:612 `export type { SseFrame } from '../sse/parse'`——api/protocol ↔ sse/parse（parse 不 import protocol…验证：parse.ts 零 api 引用 → 实为单向 re-export，非循环）。结论：**零循环** ✓。

## 5. 边界纯净度

- src/chat/blocks.ts：import protocol 类型+icons 组件（渲染分类引入 icon——blocks 是「视图模型」非纯逻辑，可接受；若求纯可将 icon 映射移出到组件层。P3）。
- src/markdown/：仅依赖 shiki/markdown-it/dompurify ✓ 纯净。
- src/sse/：parse/replay/watermark 纯净；connect 含 vue 生命周期（§1）。
- src/utils/（path/model/time/clipboard/projectColor）：零跨层依赖 ✓。

## 本阶段发现索引

F-026（新：9 组件直连 api 层违反名义分层——P3）
