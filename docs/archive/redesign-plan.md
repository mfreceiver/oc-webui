# oc-webui 前端重设计方案（redesign-plan）

> **[ARCHIVED @ 2026-08-23]** 已执行完毕，已被设计审计替代，历史细节见 git log。原路径 docs/redesign-plan.md。
> 目标读者：designer / 实施者。本文档是自包含的实施蓝图——照做即可，不需要再做设计决策。
> 依据：用户需求（抛弃现有前端，三段式布局，仿微信+ocdroid 聊天主体）、侦查报告 A（oc-webui API 范围）、侦查报告 B（ocdroid 设计），以及本方案编写时对两个仓库源码的逐文件核实（所有引用均带 `路径:行号`）。

---

## 0. 硬约束与不可偏离项

1. **技术栈不变**：Vue 3.5 + Vite 8 + TS 6，vue-router **hash 模式**（`src/router/index.ts:6`——tailscale serve 静态 handler 无 SPA fallback，hash 是硬约束，不得改 history 模式）。
2. **零新依赖**：不引入 Pinia、UI 组件库、图标库、WebSocket 库、HTTP 库。状态继续用模块级单例 ref + composables；图标继续用 unicode/内联 SVG（现有风格，`src/chat/blocks.ts:42-49` 的 CATEGORY_ICONS 即 unicode）。
3. **数据层全部保留**（见 §1.2），本次只重写 UI 层（视图/组件/样式）。
4. **双模协议兼容不变**：v2/v3 fanout 与 v4 global sessions 两条路径由 `src/api/endpoints.ts` 的 `isGlobalSessionsMode()` 决定，UI 不感知（现有 `useRecentSessions` 已封装，`src/composables/useRecentSessions.ts`）。
5. **竞态防护不变**：epoch + refreshSeq 代次闸门逻辑在 `src/composables/useMessages.ts`，重写视图时不得绕过。

---

## 1. 总体架构

### 1.1 布局结构

```
┌──────────────────────────────────────────────────────────────────────┐
│ App.vue (RouterView, 不变)                                           │
│ └─ MainShell.vue (替代现 HomeView 的 ready 态布局)                    │
│    ┌─────────────┬──────────────────────────────┬──────────────────┐ │
│    │ LeftPane    │ ChatView                     │ RightPane        │ │
│    │ 280–320px   │ (flex 1)                     │ 340–400px        │ │
│    │             │                              │                  │ │
│    │ ┌Recent────┐│ ┌TopBar(48px)──────────────┐ │ tabs:            │ │
│    │ │ sessions ││ ├StatusBanner──────────────┤ │ [文件][Diff]     │ │
│    │ │ (scroll) ││ ├MessageList (scroll)──────┤ │ [上下文]         │ │
│    │ ├──────────┤│ ├StatusSlot────────────────┤ │                  │ │
│    │ │ Linked   ││ ├Composer──────────────────┤ │                  │ │
│    │ │ projects ││ └──────────────────────────┘ │                  │ │
│    │ │ + Link   ││                              │                  │ │
│    │ └──────────┘│                              │                  │ │
│    └─────────────┴──────────────────────────────┴──────────────────┘ │
└──────────────────────────────────────────────────────────────────────┘
```

### 1.2 文件级清单（保留 / 新增 / 重写 / 删除）

**保留不动**（数据层与纯逻辑，直接复用）：

| 文件 | 作用 |
|---|---|
| `src/api/client.ts`、`src/api/endpoints.ts`、`src/api/protocol.ts`、`src/api/health.ts`、`src/api/errorCopy.ts` | 全部 API 封装 + 双模协商（`detectApiMode`、`isGlobalSessionsMode`） |
| `src/sse/parse.ts`、`replay.ts`、`watermark.ts`、`connect.ts` | 控制面/Token 面 SSE |
| `src/composables/useMessages.ts` | 消息骨架分页 + 代次闸门（INITIAL_LIMIT=20 / PAGE_LIMIT=50，anchor-merge，resyncRecovery） |
| `src/composables/useTokenStream.ts` | token 流（snapshot/delta per-part 累积，session_idle→liveDone） |
| `src/composables/useSessionList.ts` | 全量会话列表（新 UI 中仅用于未 linked 目录兜底，可暂不接线） |
| `src/composables/useRecentSessions.ts` | 左栏「近期会话」数据源（v4 global / legacy fanout 双模，5s 节流 onDigest/onResync，activityByKey） |
| `src/composables/useProjectFavorites.ts` | 「linked 项目」= favorites，localStorage `oc-webui:project-favorites`，MAX 30，MRU |
| `src/composables/usePendingCards.ts` | question/permission 卡片（asked 帧直推 + 2s trailing refetch，per-lane errors） |
| `src/composables/useCatalogs.ts` | agent catalog（lazy + seq guard） |
| `src/composables/sidDirectoryCache.ts` | sid→directory 缓存（500 FIFO） |
| `src/chat/blocks.ts` | buildRenderBlocks：conversation/reasoning/tool-run/fold 分块 + 折叠记忆 |
| `src/chat/expandCache.ts` | 展开缓存 |
| `src/markdown/renderer.ts` | renderMarkdown（Shiki lazy + DOMPurify 四道防线） |
| `src/utils/path.ts`（dirBasename/disambiguateByParent/normalizeDirKey）、`src/utils/time.ts`（formatRelativeTime） | 工具函数 |
| `src/router/index.ts` | hash 路由不变 |
| 上述文件各自的 `.test.ts` | 测试全保留 |

**新增**：

| 文件 | 作用 |
|---|---|
| `src/views/MainShell.vue` | 三栏外壳 + 启动链（从现 `HomeView.vue` 的 ReadyShell 迁移，:66-120 的 SSE 派发逻辑原样搬入） |
| `src/components/panes/LeftPane.vue` | 左栏容器（两个分区 + 比例/滚动策略） |
| `src/components/panes/RecentSessionsSection.vue` | 近期会话列表 |
| `src/components/panes/SessionRow.vue` | 单条会话行（色点+标题+副标题+徽标） |
| `src/components/panes/LinkedProjectsSection.vue` | linked 项目列表 + unlink |
| `src/components/panes/LinkProjectDialog.vue` | 「link 新项目」对话框（数据源 getDirectories） |
| `src/components/panes/RightPane.vue` | 右栏容器（tab 切换 + 抽屉模式支持） |
| `src/components/panes/FilesTab.vue` | 文件浏览 tab |
| `src/components/panes/DiffTab.vue` | diff 查看 tab |
| `src/components/panes/ContextTab.vue` | 上下文状态 tab |
| `src/components/chat/ChatView.vue` | 中栏聊天主体（替代 MessageView，复用其全部 composable 接线逻辑） |
| `src/components/chat/ChatTopBar.vue` | 顶栏（会话标题/目录色点/右栏开关） |
| `src/components/chat/ChatMessageList.vue` | 消息滚动区（分页/锚定/跳底 FAB） |
| `src/components/chat/AssistantMessageRow.vue` | 助手消息（全宽无气泡） |
| `src/components/chat/UserMessageRow.vue` | 用户消息（右侧气泡） |
| `src/components/chat/StreamingText.vue` | 流式纯文本渲染 + 150ms pacer |
| `src/components/chat/StatusSlot.vue` | 单状态槽（优先级互斥） |
| `src/components/chat/RunningPill.vue` | 运行中浮动胶囊（spinner + mm:ss） |
| `src/components/chat/ChatComposer.vue` | 输入区（替代 MessageInput） |
| `src/components/chat/StopConfirmDialog.vue` | 停止确认对话框 |
| `src/composables/useBreakpoint.ts` | 响应式断点（three/two/one 三档） |
| `src/composables/useDirectoryColor.ts` | 目录→16 色 hash 色点 |
| `src/composables/useStreamPacer.ts` | 流式 150ms 节流器 |
| `src/composables/useSessionFiles.ts` | 从当前会话消息聚合「引用过的文件路径」 |
| `src/composables/useRightPane.ts` | 右栏 tab 状态 + 选中文件/ diff 目标（模块级单例，跨组件共享） |
| `src/composables/useElapsedTimer.ts` | mm:ss 计时器（RunningPill 用） |

**重写**（保留其内部数据接线逻辑，模板与样式全换）：

| 现文件 | 去向 |
|---|---|
| `src/views/HomeView.vue` | 拆为 `MainShell.vue`（启动链 phases + SSE 派发原样保留）+ 三栏布局 |
| `src/components/MessageView.vue` | → `ChatView.vue`（`useMessages`/`useTokenStream`/`useCatalogs` 接线、滚动锚定 :458、idleFreshRead 交接 :662-755、defineExpose({onDigest,onResync}) 全部照搬） |
| `src/components/MessageInput.vue` | → `ChatComposer.vue` |
| `src/components/FileViewer.vue` | 拆为 `FilesTab.vue` + 独立 `FilePreview.vue`（classifyLegacyContent 四类判定 :1-100 逻辑原样搬） |
| `src/components/Sidebar.vue`（1012 行） | 拆为 `RecentSessionsSection.vue` + `LinkedProjectsSection.vue`（module 级记忆 maps 与 light-pull 逻辑按需迁移，见 §2.4） |
| `src/components/PermissionCard.vue`、`QuestionCard.vue` | 保留逻辑、换视觉（挂入 StatusSlot 区域） |
| `src/components/chat/PartCards.vue`、`ToolCardShell.vue`、`ToolFoldBar.vue`、`ExpandCard.vue` | 保留全部逻辑与 props 契约，仅换 class 名/样式到新 token 体系 |

**删除**：

| 文件 | 理由 |
|---|---|
| `src/components/DirectorySwitcher.vue` | 目录切换概念被「linked 项目」取代 |
| `src/components/SessionList.vue` | 全量会话列表不再是主界面元素（近期会话聚合取代） |
| `src/components/HealthPanel.vue` | 空态健康面板 → 改为 ContextTab 内的连接状态区 + 空会话占位页 |
| `src/components/SseStatus.vue` | 诊断条 → SSE 断线横幅（仿 ocdroid）+ ContextTab 详情 |
| `src/components/PendingCards.vue` | 容器组件 → 卡片直接由 StatusSlot 挂载 |
| `src/components/AgentCommandPicker.vue` | 并入 ChatComposer 的 agent 选择弹出层（逻辑保留，视觉重写） |
| 上述对应的 `.test.ts` 中纯 UI 断言部分 | 随组件删除/重写调整；数据逻辑测试保留 |

### 1.3 响应式断点（`useBreakpoint.ts`）

```ts
// 三档，matchMedia 监听，导出 Ref<'three'|'two'|'one'>
const THREE_COL_MIN = 1280  // px
const TWO_COL_MIN   = 768   // px
```

| 档位 | 视口 | 布局 |
|---|---|---|
| `three` | ≥1280px | `grid-template-columns: clamp(280px, 22vw, 320px) 1fr clamp(340px, 26vw, 400px)`，三栏常驻，栏间 1px `outlineVariant` 分隔线 |
| `two` | 768–1279px | `grid-template-columns: clamp(280px, 30vw, 320px) 1fr`；右栏变为 `position: fixed; right: 0` 的抽屉（宽 min(400px, 90vw)），由 ChatTopBar 右侧按钮开关，带半透明遮罩 |
| `one` | <768px | 单栏 = 中栏；左栏与右栏均为全屏抽屉（左栏从左侧滑出，右栏从右侧滑出），TopBar 左右各一个开关按钮 |

抽屉动画：`transform: translateX(±100%) → 0`，200ms `ease-out`；遮罩 `rgba(0,0,0,0.32)`，点击关闭。

---

## 2. 左栏规格

### 2.1 分区结构（`LeftPane.vue`）

```
┌─ LeftPane (column, 100dvh) ─────────────┐
│ Header: "oc-webui" 字标 + SSE 状态点     │  48px
│ ┌─ RecentSessionsSection ──────────────┐│
│ │ 标题行 "近期会话" + 刷新指示           ││  flex: 1 1 60%
│ │ 会话行列表 (overflow-y: auto)         ││  min-height: 0
│ └──────────────────────────────────────┘│
│ 1px 分隔线                               │
│ ┌─ LinkedProjectsSection ──────────────┐│
│ │ 标题行 "Linked 项目" + [+ Link] 按钮   ││  flex: 1 1 40%
│ │ 项目行列表 (overflow-y: auto)         ││  max-height: 40%
│ └──────────────────────────────────────┘│
└──────────────────────────────────────────┘
```

滚动策略：两区各自独立滚动；会话区占满剩余空间（flex-grow），项目区上限 40% 高度、内容少则收缩。两区标题行 `position: sticky; top: 0`。

### 2.2 近期会话（`RecentSessionsSection.vue` + `SessionRow.vue`）

**数据源**：`useRecentSessions({ favorites, perDirectoryLimit: 20, top: 10 })`——现有实现已处理 v4 global（parent:'none', limit 500, ≤5 页）与 legacy fanout 双模，直接复用，零改动。其返回的 `sessions/statuses/activityByKey/groupsByKey/hasMore/loadMore/onDigest/onResync` 全部沿用（`src/composables/useRecentSessions.ts`）。SSE 的 `session.digest` / `resync` 帧由 MainShell 派发给它（现 `HomeView.vue` 的 handleSseFrame 逻辑照搬）。

**聚合规则**：跨所有 linked 项目按 `time.updated` 倒序取 top 10（现有默认）；列表底部「加载更多」（hasMore 时）。

**SessionRow 规格**（仿 ocdroid 会话行）：

```
┌────────────────────────────────────┐
│ ●  会话标题                [徽标]   │  ← 14px medium, onSurface, 单行省略
│    project-dir · 3分钟前            │  ← 12px, onSurfaceVariant, 单行省略
└────────────────────────────────────┘
```

- **色点**：10px 圆形，颜色 = `useDirectoryColor(directory)`（djb2 hash → 16 色调色板，色值见 §5，来自 ocdroid `SemanticColors.agentPalette`）。
- **标题**：`session.title ?? session.id 前 8 位`。
- **副标题**：`dirBasename(directory)` + 「 · 」+ `formatRelativeTime(activityByKey[key] ?? time.updated)`（`src/utils/path.ts`、`src/utils/time.ts` 现成）。
- **注意力徽标**（优先级互斥，仿 ocdroid HardError>PendingInput>TransientRetry>Unread）：
  1. 该 sid 有待处理 question/permission 卡片（来自 usePendingCards）→ 实心圆点 `stateWarningFg`；
  2. `statuses[key].type === 'retry'` → `stateWarningFg` 小圆点 + 「重试中」；
  3. `statuses[key].type === 'busy'` → 12px spinner；
  4. 否则无徽标。
- **选中态**：背景 `secondaryContainer`，圆角 8px，整行可点；选中时向 MainShell emit `select({ id, directory })`（**必须带 directory**——现有 `onSelectSession` 的非空 directory 守卫保持不变）。
- 行高 56px，padding `8px 12px`，行间距 2px。
- **降级提示**：`degraded===true || partial` 时区顶部显示一条 `stateWarningFg` 细条提示「列表可能不完整」；`recentGlobalMode===false` 不显示任何模式标识（用户无感知）。

### 2.3 Linked 项目（`LinkedProjectsSection.vue`）

**数据源**：`useProjectFavorites()`（`src/composables/useProjectFavorites.ts`，模块级单例，localStorage 持久化，MRU 排序）+ `getDirectories()` 返回的 `DirectoryEntry[]`（`src/api/protocol.ts:353-361`，含 `rootSessionCount/activeRootSessionCount`）用于补充计数。

**项目行规格**：

```
┌────────────────────────────────────┐
│ ●  my-project                 [×]  │  ← 14px medium; [×]=unlink, hover 才显示
│    ~/personal_projects/my-project  │  ← 12px onSurfaceVariant 单行省略
│    3 个活跃会话 · 共 12 个          │  ← 12px onSurfaceVariant
└────────────────────────────────────┘
```

- 色点同上（与近期会话中同目录的色点同色——同一 hash 函数保证）。
- 项目名 = `dirBasename(path)`；同名项目用 `disambiguateByParent` 加父目录区分（现成工具）。
- 计数：`activeRootSessionCount` / `rootSessionCount` 来自 directoriesState；若该目录不在 getDirectories 结果里（例如手动 link 的目录），计数行省略。降级时显示「—」。
- 点击项目行 = 过滤近期会话到该目录？——**决策：不做过滤**（YAGNI，近期会话已聚合）。点击项目行 = 选中该目录下最近活跃会话（若无会话则无操作 + toast「该项目暂无会话」）。`[×]` 按钮 = `toggleFavorite(path)` 移除（favorites 是 toggle 语义，再调一次即移除），需 `confirm()` 确认。
- 「+ Link」按钮在区标题行右侧，点击打开 `LinkProjectDialog`。

### 2.4 LinkProjectDialog

- 打开时调 `getDirectories()`（`src/api/endpoints.ts:313`），列出**尚未 favorite** 的目录（用 `favoriteKeys` 集合过滤，normalizeDirKey 去重规则保持一致，`src/composables/useProjectFavorites.ts:18`）。
- 每项：`色点 + dirBasename + 完整路径 + rootSessionCount`；点击即 `toggleFavorite(path)` 加入并关闭对话框。
- 空态：「没有更多可 link 的项目」。
- 对话框规格：`surfaceContainerHigh` 背景、12px 圆角、居中 `max-width 480px`、遮罩同抽屉。
- **Sidebar.vue 迁移说明**：现 `Sidebar.vue` 的 module 级 light-pull 缓存（moduleLightSessions 等）服务于「展开收藏目录看其子会话」的旧交互；新左栏不再需要（近期会话聚合已覆盖），**该逻辑随 Sidebar 一并删除**。favorites/recent 的 props/emits 契约迁移到 MainShell→LeftPane。

---

## 3. 中栏规格（对话主体）

### 3.1 结构（`ChatView.vue`）

```
┌─ ChatView (column, 100dvh) ─────────────────────┐
│ ChatTopBar (48px)                                │
│ StatusBanner (SSE 断线/恢复横幅, 条件渲染)        │
│ ChatMessageList (flex 1, overflow-y auto)        │
│   ├─ loadMore 触发区 (顶部)                       │
│   ├─ AssistantMessageRow / UserMessageRow × N    │
│   └─ 流式消息 (StreamingText)                     │
│ StatusSlot (条件渲染, 单状态互斥)                 │
│ ChatComposer                                     │
└──────────────────────────────────────────────────┘
```

`ChatView` props 与现 `MessageView` 完全一致：`{ sessionId, directory, mode, selectedWireVersion?, serverMerge? }`；内部接线照搬现 `MessageView.vue`：`useMessages(sessionId, { directory, serverMerge, onAuthoritySettled })`、`useTokenStream(sessionId, mode, { onResync, onSessionIdle })`、`useCatalogs(directoryRef)`；滚动锚定（atBottom 判定 + loadMore prepend 后 `scrollTop += delta`，现 :458）、liveInList 消失逻辑（现 :646）、session_idle→refreshImmediate 交接（现 :662-755）、`defineExpose({ onDigest, onResync })`——**这些是行为正确性的关键，一行不改地迁移**。

### 3.2 ChatTopBar（48px）

```
[☰(one/two 档)] ● 会话标题                [agent 名] [⛶ 右栏开关]
```

- 左：窄屏档位的左抽屉开关；目录色点（10px）。
- 中：会话标题（14px medium，单行省略）。
- 右：当前 agent 名（12px `onSurfaceVariant`，来自 useCatalogs/selectedAgent）；右栏开关按钮（two/one 档位显示）。
- 背景 `surface`，底部 1px `outlineVariant` 分隔线。

### 3.3 消息视觉——微信 × ocdroid 的融合取舍

**明确取舍表**：

| 元素 | 微信风格 | ocdroid 风格 | **本方案决策** | 理由 |
|---|---|---|---|---|
| 用户消息 | 右侧绿色气泡 | 右侧 2/3 宽 + 左侧品牌色竖线 | **右侧圆角气泡**，背景 `primaryContainer`，文字 `onPrimaryContainer`，圆角 12px（右上角逐级小圆角 4px，微信式「指向尾巴」的简化）；**不加竖线** | 气泡是用户对「聊天感」的核心诉求；竖线与气泡重复，取气泡 |
| 助手消息 | 左侧白色气泡 | 全宽左对齐无容器 | **全宽左对齐无气泡**（ocdroid） | markdown/代码块在气泡内排版差；助手输出是「文档」不是「对话气泡」 |
| 头像 | 双方头像 | 无头像 | **无头像**；助手消息左侧 4px 宽、圆角 2px 的 `primary` 色短竖条作为「发言者标识」（仅装饰，不占布局宽度），用户消息无标识 | 头像在 IDE 工具里是噪音；竖条提供最低限度的角色区分 |
| 时间戳 | 消息间时间divider | footer 内 | **footer 内**：助手仅 `hh:mm`；用户 `agent · model hh:mm`（ocdroid 规格，agent/model 来自 part 元数据或会话 skeleton） | 时间divider是额外复杂度（YAGNI），footer 已够 |
| 气泡尾巴 | 有 | 无 | 无（用角部圆角差异暗示方向） | 简化 |

**UserMessageRow**：`align-self: flex-end; max-width: min(66%, 480px)`（480px 上限验证自 ocdroid `ChatMessageRow.kt:72`）；padding `10px 14px`；footer 在气泡下方右对齐，11px `onSurfaceVariant`。

**AssistantMessageRow**：全宽，padding `4px 16px`；正文 renderMarkdown 渲染（`src/markdown/renderer.ts` 复用）；footer 左对齐 11px `onSurfaceVariant`。

### 3.4 流式渲染策略（ocdroid pacer → Vue 映射）

ocdroid：150ms pacer 节流 + 流式期纯文本 + 完成后一次性 markdown + HeightAnchor 防闪烁（侦查报告 B）。Vue 映射：

**`useStreamPacer.ts`**：

```ts
// 输入: source: Ref<string>（useTokenStream 的 liveText，高频变动）
// 输出: paced: Ref<string>（最多每 150ms 更新一次）
export function useStreamPacer(source: Ref<string>, intervalMs = 150) {
  const paced = ref(source.value)
  let timer: number | undefined
  let pending = false
  watch(source, (v) => {
    if (timer !== undefined) { pending = true; return }  // 节流窗内，只标记
    paced.value = v                                       // 窗口外立即更新（首字节低延迟）
    timer = window.setTimeout(() => {
      timer = undefined
      if (pending) { paced.value = source.value; pending = false }
    }, intervalMs)
  })
  // source 停止增长（liveDone）时 flush 一次保证终态一致
  return { paced }
}
```

**StreamingText.vue**：
- 流式中（`liveDone===false`）：渲染 `paced` 为**纯文本**，`white-space: pre-wrap; word-break: break-word`，等宽度量同正文；不做 markdown。
- 完成（`liveDone===true` 或 liveInList 接手）：**一次性** `renderMarkdown(fullText)` 替换（现 MessageView 的 liveInList 交接已保证原子切换，:646）。
- **防闪烁/防跳动**：流式容器 `min-height` 取上一帧高度（ResizeObserver 记录），切换瞬间不塌陷；atBottom 时每次 paced 更新后 `scrollToBottom`（沿用现有 atBottom 判定）。

### 3.5 工具卡片体系

**完全复用** `src/chat/blocks.ts` 的 `buildRenderBlocks`（conversation/reasoning/tool-run/fold 分块、CATEGORY_ICONS `▤ ✎ ❯ ◌ ☑ ⚙`、≥2 连续同类折叠、foldKey 记忆）与 `PartCards.vue`/`ToolFoldBar.vue`/`ExpandCard.vue` 的逻辑和 props 契约，**只做视觉重写**：

- **ToolCardShell**：无边框单行卡（ocdroid BasicTool）——背景 `surfaceVariant` 50% 透明、6px 圆角、padding `6px 10px`、图标 14px + 摘要文本 13px 单行省略；running 态左侧 12px spinner。
- **FoldBar**（≥2 折叠条）：固定顺序图标 + 计数（`▤n ✎n ❯n ◌n`，对应 ocdroid 的 📄✏️💻🧠），6px 圆角 `surfaceVariant` 背景；展开/折叠箭头旋转 200ms；**不做 ocdroid 的 slot-machine 翻转动画**（web 上性价比低，决策记录见 §7）。
- **Patch/diff 着色**：新增行 `diffAddedFg`(#66BB6A)、删除行 `diffDeletedFg`(#EF5350)、修改文件 `diffModifiedFg`(#FFA726)——固定语义色不随主题变（ocdroid SemanticColors.kt 同款）。
- **ReasoningCard**：`onSurfaceVariant` 斜体 13px，左侧 2px `outlineVariant` 竖线。
- **ExpandCard**：状态机（idle/loading/failed/exhausted/expanded）与 `refSnapshot` 重置逻辑不变（`src/components/ExpandCard.vue`）；「内容超过可展开大小限制」的 exhausted 文案保留；视觉换 token。

### 3.6 StatusSlot（单状态槽，优先级互斥）

位置：消息列表与 Composer 之间。任一时刻只显示**一个**状态，优先级（高→低，同 ocdroid）：

1. **Permission**：`usePendingCards` 的 permissions 非空 → PermissionCard（v3/v2 双路径 reply 逻辑现成，`src/api/endpoints.ts:1101`；per-card in-flight latch `${directory}\0${id}` + 乐观移除 + isMissingCardError stale 提示，全部从 HomeView 照搬）
2. **Question**：questions 非空 → QuestionCard（reply/reject）
3. **LastError**：useMessages 的 error/recoveryError → 错误条 + 「重试」按钮（retryRecovery）
4. **Retry**：当前 sid 的 sessions/status 为 retry → 「连接重试中…」
5. **Compacting**：消息流中出现 compacting 标记（若 skeleton 无此信息则该态永远不出现，占位保留）
6. **Running**：useTokenStream active 或 status busy → RunningPill
7. **Connecting**：SSE 重连中

实现：`computed activeStatus` 返回单一 discriminated union，`v-if` 链渲染。**多张 Permission/Question 卡同时存在时**：StatusSlot 内垂直堆叠该类的所有卡（同类不互斥，跨类互斥）——这是与 ocdroid 的唯一偏差，因为 web 端垂直空间充裕。

**RunningPill**：右下浮动胶囊（`position: sticky; bottom: 8px; align-self: flex-end`），圆角 999px（pill），`surfaceContainerHigh` 背景 + 1px `outlineVariant`，14px spinner + `mm:ss` 计时（`useElapsedTimer`，从 status 变 busy 或首帧 delta 起计时）。

### 3.7 ChatComposer

```
┌──────────────────────────────────────────┐
│ [Agent] │ 多行输入 (maxRows 3) │ [Send/Stop] │
└──────────────────────────────────────────┘
```

- **[Agent] 按钮**：显示当前 agent 名，点击弹出 agent 选择层（现 `AgentCommandPicker.vue` 的 catalog 过滤逻辑保留：hidden!==true；视觉重写为 8px 圆角弹出菜单，向上展开）。选中写入 `selectedAgent`，session/directory 变化时重置（现 MessageView :86-91 逻辑保留）。**不实现 ocdroid 的 [+] 附件按钮**——后端 `TextPromptInput` 是 text-only 子集（`src/api/protocol.ts:412-419`），无附件 API，[+] 会是死按钮。
- **输入框**：textarea 自动增高，max 3 行（约 72px），超出内部滚动；10px 圆角、`surfaceVariant` 背景、聚焦时 1px `primary` 描边。占位文本随状态变化：idle「输入消息…」/ running「Agent 运行中，可随时打断」/ 未选会话「先在左侧选择一个会话」。
- **快捷键**：`Enter` 换行，`Ctrl+Enter`（mac 上 `Cmd+Enter`）发送——与 ocdroid 一致（微信桌面版同款，用户无学习成本）。
- **Send/Stop 切换**：输入非空且未运行 → Send（`primary` 圆形按钮 36px）；运行中 → Stop（`error` 色）。**Stop 需确认对话框**（StopConfirmDialog：「确定要中止当前运行吗？」确认后调 `abortSession`，`src/api/endpoints.ts:1044`）。
- **发送流**：`sendPrompt(sid, { parts:[{type:'text',text}], agent? }, directory, mode)`（:1026）；发送成功后清空输入、scrollToBottom；失败在 StatusSlot 显示 LastError。
- **Question/Permission 卡片挂载位置**：StatusSlot（见 §3.6），卡片动作（actQuestionReply/actQuestionReject/actPermissionReply）的 latch/乐观移除/stale 逻辑从现 `HomeView.vue` 原样迁移到 MainShell，经 props 传给 StatusSlot。

### 3.8 分页加载

- 上滚接近顶部（scrollTop < 200px）且 `hasMore` → `loadMore()`（PAGE_LIMIT=50）；加载后维持锚定（`scrollTop += 新增高度`，现 :458 逻辑迁移）。
- 顶部显示「加载更早的消息…」细条（loadingMore 时 spinner）。
- 右下「跳底」FAB（仿 ocdroid NavFAB）：仅当非 atBottom 时出现，圆形 40px `surfaceContainerHigh` + 阴影，点击 scrollToBottom。

### 3.9 StatusBanner（SSE 断线横幅）

`sse.lastError && !connected`（现 HomeView 的判断）时，TopBar 下方全宽横幅：`errorContainer` 背景、`onErrorContainer` 文字：「连接已断开，正在重连…」+ 重试次数；恢复后 300ms 淡出。取代现 SseStatus 诊断条（诊断信息移入右栏 ContextTab）。

---

## 4. 右栏规格

`RightPane.vue`：顶部 tab 条（三个 tab，14px，选中下划线 2px `primary`），内容区 overflow-y auto。tab 状态由 `useRightPane`（模块级单例 ref）管理，跨组件共享（中栏消息里的文件引用可直接联动右栏打开对应文件）。

### 4.1 Files tab（`FilesTab.vue` + `FilePreview.vue`）

**关键事实**：slimapi **没有目录列举 API**——只有 `getFileContent(directory, path)`（需已知路径，验证见侦查报告 A）。因此文件浏览的数据源是「会话引用过的文件」：

**`useSessionFiles.ts`**（新增）：对当前会话 `messages` 做 computed 扫描，从以下来源聚合路径（去重、按最近引用排序）：
1. tool part 的 `state.input` 白名单字段 `path/filePath/file_path`（PartCards 已有同款安全投影逻辑可借鉴）；
2. patch part 的 `files[].path`；
3. expandRefs 中 href 指向 `/slimapi/file/content?...path=` 的；
4. diff 展开结果里的文件路径（与 DiffTab 共享）。

**UI**：
- 上半：文件路径列表（每行：文件类型图标 + basename + 目录部分 12px `onSurfaceVariant`）；顶部一个手动路径输入框（「输入路径打开…」回车加载，兜底用）。
- 下半/切换：`FilePreview.vue`——点击文件后 `getFileContent(directory, path)`，内容分类逻辑**原样搬自**现 `FileViewer.vue:1-100` 的 `classifyLegacyContent`：text（≤200_000 字符，`TEXT_PREVIEW_MAX_CHARS`，renderMarkdown 或 pre 渲染）/ image（MIME 白名单 png,jpeg,webp,gif → data-URL）/ download（Blob）/ unsupported（fail-safe 提示）。RFC 6838 restricted-name MIME 校验保留。
- **与 VITE_ENABLE_FILE_LINKS 的关系（显式处理）**：该 flag（`src/markdown/renderer.ts:166-173`，默认 off）**只**控制 markdown 正文内 `/slimapi/file/content` 链接的可点性，保持不变；右栏 FilesTab 是独立面板，**不读该 flag**，永远可用。markdown 内文件链接在 flag 开启时的点击行为改为：不再弹 modal，而是 `useRightPane.openFile({ directory, path })` 联动右栏打开（MessageView :167-188 的 delegation 逻辑迁移后改这一行）。

### 4.2 Diff tab（`DiffTab.vue`）

**数据源**（两层）：
1. **会话级汇总**：`SessionSkeleton.summary { additions, deletions, files }`（`src/api/protocol.ts:322`）——选中会话后从 sessions 列表项或 `getSessionSkeleton(sid)` 获得，显示头部统计条：「+additions −deletions · files 个文件」。
2. **逐文件 diff**：ExpandCategory `info_summary_diffs`（message 级展开，`src/api/endpoints.ts:611`，`data.diffs` 数组）——扫描当前会话消息的 `info.expandRefs` 找 category==='info_summary_diffs' 的条目，点击/自动展开取 `diffs[]`，每文件一个手风琴卡：文件名 + 状态色点（modified #FFA726 / added #66BB6A / deleted #EF5350）+ 折叠的 unified diff 文本（逐行着色，`+` 行 `diffAddedFg` 背景 8% 透明，`-` 行同理，`@@` 行 `stateInfoFg`）。

**降级方案**（diff 数据不足时，**必然会出现**，因为 info_summary_diffs 只在有 summary 的消息上存在）：
- 无 diff expandRef 但有 summary 计数 → 只显示统计条 + 灰字「该会话暂无可展开的逐文件 diff」；
- 两者皆无 → 空态插画文案「尚无 diff——会话产生文件修改后会出现在这里」。
- v2 模式无 expand API → 整个逐文件区隐藏，只留统计条（`mode` 已知，条件渲染）。

### 4.3 Context tab（`ContextTab.vue`）

**关键事实（已核实）**：slimapi v2/v3/v4 **没有任何 token/context usage 字段**（SessionSkeleton :312-324 无 usage；sessions/status 只有 busy/idle/retry，`src/api/protocol.ts:383-387`）。**ocdroid 的 ContextUsageRing（用量百分比双环）无法移植**——这是侦查报告 B 与本仓库数据面的硬冲突，决策见 §7.4。本 tab 改为「状态总览」：

- **当前会话卡**：agent / model / 消息数 / summary diff 计数 / `time.created`/`updated`（formatRelativeTime）；当前运行状态（busy/idle/retry，来自 `getSessionStatus()` 的轮询或 useRecentSessions 的 statuses）。
- **连接状态卡**：控制面 SSE 状态（connected/重连次数/last heartbeat 时间，来自 useControlSse 返回值）+ token 流状态（useTokenStream 的 status/heartbeatCount/lastEventAt——这些诊断字段现成都暴露，:returns）；版本协商信息（mode + selectedWireVersion）。取代被删的 SseStatus/HealthPanel。
- **Linked 项目状态表**：每个 linked 项目一行：色点 + 项目名 + 活跃/总会话数 + 该项目会话的 busy 计数（statuses 聚合）。
- **样式**：若未来 slimapi 增加 usage 字段，预留 `UsageRing.vue` 位（双环 SVG，4 段色阶 <25% `primary` / 25–50% `stateSuccessFg` / 50–75% `stateWarningFg` / ≥75% `error`，阈值验证自 ocdroid `ChatContextUsageRing.kt:25-37`）——本期不实现，仅 ContextTab 顶部留注释位。

---

## 5. 设计系统（CSS 变量 token 表）

全部写入 `src/style.css`（替换现有内容）。主题：默认跟随 `@media (prefers-color-scheme: dark)`，并提供 `:root[data-theme="light"|"dark"]` 手动覆盖（html 属性优先于 media query）。色值**逐项核实自** ocdroid `ui/theme/Color.kt` 与 `ui/theme/SemanticColors.kt`。

### 5.1 颜色

```css
:root, :root[data-theme="light"] {
  /* brand & text */
  --primary: #3B5CF6;          --on-primary: #FFFFFF;
  --primary-container: #D7E3FF; --on-primary-container: #001A41;
  --secondary-container: #D3E4F8; --on-secondary-container: #101C2B;
  /* surfaces */
  --bg: #FAFAFA;               --on-bg: #161616;
  --surface: #FFFFFF;          --on-surface: #161616;
  --surface-variant: #F2F2F2;  --on-surface-variant: #5C5C5C;
  --surface-c-low: #FAFAFA;    --surface-c: #F2F2F2;
  --surface-c-high: #EEEEEE;   --surface-c-highest: #DBDBDB;
  /* lines */
  --outline: #808080;          --outline-variant: rgba(20,0,0,0.08); /* #14000000 */
  /* error */
  --error: #B82D35;            --error-container: #FCECEB;  --on-error-container: #410002;
  /* semantic (light values) */
  --state-success-fg: #157A3B; --state-info-fg: #2C47C8;
  --state-warning-fg: #8A5A00; --state-slim-fg: #1565C0;
  /* diff (fixed, theme-independent) */
  --diff-modified-fg: #FFA726; --diff-added-fg: #66BB6A;
  --diff-deleted-fg: #EF5350;  --diff-untracked-fg: #90A4AE;
  /* inverse */
  --inverse-surface: #242424;  --inverse-primary: #9DB5F5;
}
:root[data-theme="dark"] { /* 同时在 @media (prefers-color-scheme: dark) 内对 :root 重复一遍 */
  --primary: #8FA3F8;          --on-primary: #0F1A4E;
  --primary-container: #26367E;--on-primary-container: #DBE1FF;
  --secondary-container: #3A485C; --on-secondary-container: #D3E4F8;
  --bg: #080808;               --on-bg: #FAFAFA;
  --surface: #161616;          --on-surface: #FAFAFA;
  --surface-variant: #2E2E2E;  --on-surface-variant: #AEAEAE;
  --surface-c-low: #242424;    --surface-c: #2E2E2E;
  --surface-c-high: #3A3A3A;   --surface-c-highest: #5C5C5C;
  --outline: #808080;          --outline-variant: rgba(255,255,255,0.08); /* #14FFFFFF */
  --error: #F17471;            --error-container: #461516;  --on-error-container: #FFDAD6;
  --state-success-fg: #6BD586; --state-info-fg: #9DB5FF;
  --state-warning-fg: #FFB74D; --state-slim-fg: #64B5F6;
  /* diff fixed 同 light */
  --inverse-surface: #5C5C5C;  --inverse-primary: #1B5FD3;
}
```

**目录色点调色板**（16 色，`useDirectoryColor`：djb2(path) % 16）：`#6CB4EE #E8A838 #66BB6A #AB7FD0 #5B9BD5 #ED7D31 #70AD47 #9B72CF #E06666 #4ECDC4 #F4B942 #6C8EBF #CC6B99 #7EC8A0 #D4A76A #8FBCBB`（浅深主题共用，与 ocdroid agentPalette 一致）。

### 5.2 间距 / 圆角 / 字号 / 图标

```css
:root {
  /* 4px 网格 */ 
  --sp-1: 4px;  --sp-2: 8px;  --sp-3: 12px;
  --sp-4: 16px; --sp-6: 24px; --sp-8: 32px;
  /* 圆角（ocdroid Shape.kt 5 档 + pill） */
  --r-xs: 4px;  --r-sm: 6px;   /* tool 卡 */
  --r-md: 8px;  --r-lg: 10px;  /* 通用卡/输入框 */
  --r-xl: 12px;                /* 气泡/Q卡/对话框 */
  --r-pill: 999px;
  /* 字号 */ 
  --fs-caption: 11px; --fs-small: 12px; --fs-body: 14px;
  --fs-title: 15px;   --fs-large: 18px;
  /* 图标 */ 
  --icon-xs: 14px; --icon-sm: 18px; --icon-md: 24px; --icon-lg: 28px; --icon-xl: 32px;
  /* 阴影（仅 FAB/对话框/抽屉） */
  --elev-1: 0 1px 3px rgba(0,0,0,0.12);
  --elev-2: 0 4px 16px rgba(0,0,0,0.16);
}
```

正文 `font-family` 沿用系统栈，body 14px/1.55（现 15px 降为 14px，聊天密度更高）；代码块 `ui-monospace` 栈 13px。

### 5.3 组件视觉速查

| 组件 | 背景 | 圆角 | 其它 |
|---|---|---|---|
| 用户气泡 | primary-container | 12px（右上角 4px） | max-width min(66%,480px) |
| 工具卡 | surface-variant 50% | 6px | 单行，14px 图标 |
| FoldBar | surface-variant | 6px | 图标+计数横排 |
| 会话行（选中） | secondary-container | 8px | 高 56px |
| Q/P 卡 | surface-c-high | 12px | 1px outline-variant |
| RunningPill | surface-c-high | pill | sticky 右下，elev-1 |
| Composer 输入框 | surface-variant | 10px | focus 描边 primary |
| 对话框/抽屉 | surface-c-high | 12px（抽屉 0） | elev-2 + 遮罩 rgba(0,0,0,.32) |
| 顶栏/Tab 条 | surface | 0 | 底 1px outline-variant |

---

## 6. 实施计划（分阶段，每阶段独立可验证）

> 全程 `pnpm build`（= `vue-tsc -b && vite build`）必须零错误；每个阶段结束跑 `pnpm test`（vitest run）。UI 走查用 `pnpm dev` 手工进行，走查点逐条列出。

### Phase 0 — 设计 token + 三栏外壳（0.5 天）

- **新增**：`src/composables/useBreakpoint.ts`、`src/views/MainShell.vue`（先只放三栏空容器 + 启动链/SSE 派发骨架，从 HomeView 迁移）。
- **修改**：`src/style.css`（全量替换为 §5 token 表 + 基础 reset）。
- **暂不删** HomeView——MainShell 先并存，路由切到 MainShell，HomeView 留作回退（Phase 4 删）。
- **验证**：`pnpm build`；手工：三个断点档（1280/1024/600px 宽）下栏宽、分隔线、抽屉滑出动效正确；深浅主题切换（系统级）色值正确。

### Phase 1 — 左栏（1 天）

- **新增**：`panes/LeftPane.vue`、`RecentSessionsSection.vue`、`SessionRow.vue`、`LinkedProjectsSection.vue`、`LinkProjectDialog.vue`、`composables/useDirectoryColor.ts`。
- **修改**：`MainShell.vue`（接 useProjectFavorites/useRecentSessions/getDirectories，props 下发；select/toggleFavorite 事件）。
- **验证**：
  - 单测：`useDirectoryColor.test.ts`（同路径同色、16 色内、djb2 稳定）；SessionRow 徽标优先级（question>retry>busy）可用现有 statuses mock 写组件测试（vitest + @vue/test-utils 已在 devDeps）。
  - 现有 `useRecentSessions`/`useProjectFavorites` 测试**不许动且必须全绿**（数据源零改动证明）。
  - 手工：link/unlink 项目、会话选中联动中栏、partial/degraded 提示条、加载更多。

### Phase 2 — 中栏聊天（2 天，核心）

- **新增**：`chat/ChatView.vue`、`ChatTopBar.vue`、`ChatMessageList.vue`、`AssistantMessageRow.vue`、`UserMessageRow.vue`、`StreamingText.vue`、`StatusSlot.vue`、`RunningPill.vue`、`ChatComposer.vue`、`StopConfirmDialog.vue`、`composables/useStreamPacer.ts`、`useElapsedTimer.ts`。
- **迁移（逻辑照抄，模板重写）**：`MessageView.vue` → `ChatView.vue`（§3.1 列出的全部行为逻辑）；`MessageInput.vue` → `ChatComposer.vue`；`AgentCommandPicker.vue` 的 catalog 逻辑 → Composer 弹出层；`PermissionCard.vue`/`QuestionCard.vue`/PendingCards 动作逻辑 → StatusSlot；`PartCards/ToolCardShell/ToolFoldBar/ExpandCard` 仅换 class/样式。
- **修改**：`MainShell.vue`（q/p 卡片动作 latch 逻辑从 HomeView 迁入并接线 StatusSlot）。
- **验证**：
  - 单测：`useStreamPacer.test.ts`（150ms 节流、首字节即显、终态 flush）；StatusSlot 优先级互斥（逐优先级 mock）；`buildRenderBlocks` 现有测试不动且全绿。
  - 手工走查点：①用户/助手消息视觉与对齐；②流式期间纯文本 + 完成后 markdown 一次性切换不闪烁（开 DevTools 节流网络验证 pacer）；③工具折叠条计数与展开记忆；④Running→Stop 确认→abort；⑤question/permission 卡片 reply/reject 后乐观消失、stale 提示；⑥上滚分页锚定不跳；⑦跳底 FAB；⑧SSE 断线横幅。

### Phase 3 — 右栏（1 天）

- **新增**：`panes/RightPane.vue`、`FilesTab.vue`、`DiffTab.vue`、`ContextTab.vue`、`chat/FilePreview.vue`（classifyLegacyContent 从 FileViewer 迁入）、`composables/useSessionFiles.ts`、`useRightPane.ts`。
- **修改**：markdown 文件链接点击行为改为联动右栏（flag 开启时；见 §4.1）。
- **验证**：
  - 单测：`useSessionFiles.test.ts`（tool input/patch files/expandRef 三来源聚合去重排序）；classifyLegacyContent 现有 FileViewer 测试迁移后全绿。
  - 手工：文件列表随会话切换更新、文本/图片/二进制三类预览、手动路径输入、Diff tab 三种降级态（有逐文件/只有计数/全空）、Context tab 状态卡与连接诊断。

### Phase 4 — 收尾与删除（0.5 天）

- **删除**：`HomeView.vue`、`Sidebar.vue`、`SessionList.vue`、`DirectorySwitcher.vue`、`MessageView.vue`、`MessageInput.vue`、`FileViewer.vue`、`PendingCards.vue`、`HealthPanel.vue`、`SseStatus.vue`、`AgentCommandPicker.vue`（及各自纯 UI 测试；数据逻辑测试已在前面阶段确认保留）。
- **新增**：空会话占位（未选会话时中栏显示品牌空态 + 「从左侧选择一个会话」）。
- **验证**：`pnpm build && pnpm test` 全绿；全断点全主题走查一遍；`grep -r "HomeView\|Sidebar" src/` 无残留引用。

**测试基线注意**：重写组件时其 `.test.ts` 中针对旧 DOM 结构的断言会失效——允许重写这些测试，但**禁止删除行为断言**（如 q/p latch、竞态丢弃、双模分支），只更新选择器。

---

## 7. 风险与决策记录

| # | 决策 | 取舍 | 理由 / 风险 |
|---|---|---|---|
| 7.1 | **不引入组件库**（Naive/Element 等），维持零依赖 | 放弃现成组件的省事 | 现有生态零运行时 UI 依赖（package.json 仅 dompurify/markdown-it/shiki/vue/vue-router），引入组件库 = 包体积 + 主题体系冲突 + 升级负担；所需组件（气泡/卡片/抽屉/对话框）都是几十行 CSS 的事 |
| 7.2 | **不引入 Pinia**，继续模块级单例 ref + composables | 放弃 devtools/time-travel | 现有 useProjectFavorites/useRecentSessions 已是此模式且测试完备；新增 useRightPane/useDirectoryColor 沿用同模式，一致性优先 |
| 7.3 | **流式渲染 = 150ms pacer + 纯文本期 + 一次性 markdown**（§3.4） | 流式期无语法高亮 | 忠实映射 ocdroid 已验证的模式；逐帧 markdown 会触发 Shiki 反复解析，性能与闪烁双输。pacer 用「窗口外立即更新」保证首字节低延迟 |
| 7.4 | **ContextUsageRing 不移植**——slimapi 无 token usage 数据（已核实 protocol.ts 全量类型） | 右栏「上下文」tab 降级为状态总览 | 硬数据缺失，造不出百分比。预留 UsageRing 位，待 slimapi 加字段后低成本接入（色阶/双环规格已按 ocdroid 源码记录） |
| 7.5 | **Files tab 数据源 = 会话引用文件聚合 + 手动路径输入**，不做真文件树 | 不能浏览任意目录 | slimapi 无列目录 API（只有 getFileContent）；造文件树需后端配合。聚合方案覆盖 95% 场景（用户想看的就是 agent 碰过的文件），手动输入兜底 |
| 7.6 | **VITE_ENABLE_FILE_LINKS 保持原语义**，仅管 markdown 内链接；右栏 viewer 不受其限 | flag 语义不一致的表面风险 | 该 flag 是 markdown 渲染安全防线 L4 的一部分（renderer.ts:166-173），动它影响面大；右栏是独立面板，天然可控。flag 开启时链接点击从 modal 改为右栏联动（一行改动） |
| 7.7 | **助手消息无气泡**（ocdroid），用户消息有气泡（微信） | 与「纯微信」预期有偏差 | 助手输出以 markdown/代码为主，气泡内排版差是共识；用户消息短，气泡提供方向感。这是两风格融合的最优点 |
| 7.8 | **不做 ocdroid FoldBar 的 slot-machine 翻转动画** | 少一个「哇」点 | web 上需 FLIP/计数器逐位滚动，性价比低；用 200ms 箭头旋转 + 高度过渡即可，后续可增量加 |
| 7.9 | **[+] 附件按钮不实现**（替换为 Agent 按钮） | 与 ocdroid 视觉差异 | 后端 TextPromptInput 是 text-only 子集（protocol.ts:412-419），无附件 API，放 [+] 是死按钮 |
| 7.10 | **hash 路由不变**；MainShell 仍是 `/` 单路由 | 会话选择不进 URL | 现状如此（HomeView 单路由）；tailscale 静态 serve 限制（router/index.ts:6 注释）。会话深链可作为后续独立需求 |
| 7.11 | **Sidebar 的 light-pull 缓存逻辑随删除放弃** | 旧交互「展开收藏目录」消失 | 新左栏用近期会话聚合覆盖该场景（useRecentSessions 的 groupsByKey/activityByKey 已提供等价信息），代码减 1012 行 |
| 7.12 | **StatusSlot 同类卡片堆叠**（与 ocdroid 单卡不同） | 优先级语义轻微偏移 | web 垂直空间充裕；多张 question 卡并存时折叠会丢失可操作性 |

### 遗留风险

- **R1 双模分支的手工验证**：legacy fanout（v2/v3）路径需要真实旧版 sidecar 环境；Phase 1/2 走查至少跑一遍 `VITE_LEGACY_FAVORITE_FANOUT=1` 强制回退模式（endpoints.ts:124）。
- **R2 流式 pacer 与 liveInList 交接的边界**：pacer 窗口内恰好 session_idle → refreshImmediate 的路径需专门走查（Phase 2 走查点②，用网络节流复现）。
- **R3 useSessionFiles 的路径投影安全**：沿用 PartCards 的「runtime guard 失败降级」原则——任何畸形 part 不得让文件列表崩溃（单测覆盖畸形输入）。
