# v5 重写特性对等清单

本清单记录 v5 Wave 1–4 完成后的可见能力与兼容边界。依据包括当前
`AGENTS.md`、`README.md`、`git log` 中各 wave 提交，以及被 Wave 4 删除的旧测试名。
“保留”表示当前入口仍有生产消费者；“移除”表示明确退役；“未对等/不确定”表示
底层能力仍在但当前 UI 未形成完整用户路径，不能按旧 README 的说法宣称已对等。

## 保留

| 功能 | 状态 | v5 落点 / 说明 |
|---|---|---|
| v4-only 启动门闩 | 保留 | `src/api/bootstrap.ts` 在应用启动时校验服务版本；REST/SSE 固定 v4。 |
| 会话浏览与目录切换 | 保留 | `src/features/sessions`、`src/views/WorkspaceView.vue`；支持全局列表、目录关联、搜索、状态与分页。 |
| 根/子会话导航 | 保留 | 左栏按需读取 children，选中子会话时保持父子拓扑与活动状态。 |
| 消息骨架分页与全文展开 | 保留 | `src/state/SessionMessageStore.ts`、`messageSync.ts` 与 chat controller；按需调用 full/expand 资源。 |
| 发送、中止、回退、分叉 | 保留 | `src/features/chat/controllers/useChatSessionController.ts`；分叉后导航到新会话。 |
| 会话重命名、归档、删除 | 保留 | session feature controller 与 pane 菜单保持完整写路径。 |
| SSE 控制面与 token 流 | 保留 | `src/sse/`（原 Wave 1 的 `sse2`）统一负责 parser、replay cursor、退避、heartbeat 与控制事件。 |
| 断线恢复与权威重拉 | 保留 | 连续性断裂走 resync；token 缓冲达到上限时主动重连，状态层重新取得权威消息。 |
| pending workflow 状态 | 保留（状态层） | `src/state/WorkflowStore.ts` 继续跟踪 question/permission，并驱动会话 pending 标记。 |
| 右栏上下文、文件、Diff | 保留 | `src/components/panes/RightPane.vue` 及三个 tab；读请求使用新 resources。 |
| 全局动作执行 | 保留 | actions catalog、确认、执行结果与动作结果 Markdown 展示仍在。 |
| Markdown 安全渲染与 Shiki | 部分保留 | `src/markdown/renderer.ts` 仍用于动作结果；保留 HTML 转义、链接策略、DOMPurify 与双主题高亮。 |
| ETag/304 与并发失效保护 | 保留 | `src/api/cache.ts`；按 path/query/directory 隔离，并用 key generation + epoch CAS 防止迟到请求回填。 |
| 客户端身份头 | 保留 | `src/api/clientIdentity.ts` 为 transport/SSE 注入名称、版本与原生 UUID 客户端 ID。 |
| 响应式三栏/抽屉与深链 | 保留 | `src/layouts`、workspace pane controller 与 hash router；pane/favorites 状态继续持久化。 |

## 明确移除

| 退役项 | 理由 / 终态 |
|---|---|
| 旧 API facade（`endpoints/protocol/client/health/readiness`） | 被 `transport/bootstrap/contracts/codecs/resources` 分层取代；活跃消费者均已迁移。 |
| 旧 `src/sse/` connect/replay/diagnostic-buffer 栈 | 被 Wave 1 新实现取代；新实现最终改名为干净的 `src/sse/`。 |
| 旧消息、token、pending composable 状态源 | `useMessages`、`useTokenStream`、`usePendingCards`、SID/skeleton cache 被 `src/state` 与 feature controllers 取代。 |
| 旧 chat block 构建与 renderer 栈 | `src/chat/blocks.ts`、旧 ChatMessageList/PartCards/消息行/streaming 卡片被 `src/state/blocks` 与 `src/features/chat/parts` 取代。 |
| v2/v3 协议协商与叙事 | 不再探测、选择或降级到旧 wire 版本；所有 transport 请求固定 v4。当前 SSE 对 `.v2` 事件名的识别只是服务端事件别名，不是协议版本协商。 |
| 旧 sidecar/thin-route 降级 | 删除 readiness 堆叠探测、`thin_route_not_found` 特判及旧 sidecar 错误文案；启动失败直接由 v4 bootstrap/transport 报告。 |
| 手写 UUID fallback | 不再用 `crypto.getRandomValues` 拼 UUID；只有合法的原生 `crypto.randomUUID()` 才发送 `X-Client-Id`，否则省略。 |
| WebKit 专用 fallback | 删除 `::-webkit-scrollbar` 与按 WebKit selector 分叉的样式路径；滚动条只用标准属性。旧 font smoothing、dark media 重复与 color-mix fallback 已在 Wave 3 清理。 |
| 旧 model 形状兼容工具 | `src/utils/model.ts` 仅接受历史对象形状且无生产消费者，连同测试删除。 |
| 近似 turn-edge 时长/stream pacer/drawer 单例 | 三个 composable 无生产消费者；状态流与 workspace pane controller 已接管实际职责。 |
| 不再使用的旧组件契约测试 | 仅验证已删除模块、旧 props 或旧 wire 形状的测试同步退役；新 state/API/SSE/feature 测试继续覆盖终态。 |

## v5 新增或强化

- **唯一请求出口**：`src/api/transport.ts` 集中处理 selector、identity、错误分类、
  abort/retry 与 ETag CAS；contracts/codecs 将运行时 wire 数据投影成严格类型。
- **单一权威状态**：normalizer/reducer、`SessionMessageStore`、`WorkflowStore` 与
  session index store 取代组件级重复缓存。
- **feature controller 边界**：写路径与生命周期状态经 `src/features` 装配；组件直连
  API 只限读端点和纯函数工具。
- **SSE cursor 所有权明确**：parser、stream、replay 与 control adapter 分层，避免旧栈
  connect/replay/诊断缓冲多处维护连续性。
- **严格 TypeScript 基线**：`strict`、`exactOptionalPropertyTypes`、
  `noUncheckedIndexedAccess` 全量启用，app/node/test 工程均零诊断。
- **UI/CSS 分层**：`src/ui` primitives、`src/layouts`、`src/styles` 与统一 design tokens
  取代散落的壳层和浏览器 fallback。

## 对等状态 / 仍待协议确认

| 项目 | 当前结论 | 后续验收方式 |
|---|---|---|
| question/permission 交互应答 | **已对等**。`src/features/chat/workflow/QuestionCardView.vue` 与 `PermissionCardView.vue` 通过 `WORKSPACE_CONTROLLERS` 消费 `WorkflowStore`，支持回答、拒绝、允许与乐观消失。 | `src/features/chat/workflow/*.test.ts` 与 `ChatSessionView.test.ts` 覆盖当前会话过滤、提交和消失。 |
| agent/model/command 选择器与 `/command` 补全 | **已对等**。`src/features/chat/composer/ChatComposer.vue` 使用菜单原语提供 agent/model 选择和命令补全；`useComposerPreferences.ts` 按目录持久化选择，controller 将选择写入 prompt。 | `ChatComposer.test.ts` 与 `useChatSessionController.test.ts` 覆盖交互、恢复和发送载荷。 |
| 聊天消息 Markdown + Shiki | **已对等**。`src/features/chat/parts/PartRenderer.vue` 对 live text/reasoning 保持纯文本，对 settled 内容通过 `src/markdown/renderer.ts` 的 sanitizer facade 渲染 Markdown；高亮器就绪时重新渲染 settled 内容。 | `PartRenderer.test.ts` 覆盖 live 纯文本与 settled 安全 Markdown，`PartRenderer.highlighter.test.ts` 锁定高亮器就绪刷新链。 |
| provider error 展示与重试 | **已裁定：v4 错误采用作用域分层。per-session 错误由 `session.digest.lastError` 承载；独立 `session.error` 专用于无 session 归属的 workspace/application 错误。WebUI 已按两条通道分别管理和展示。** | `ErrorStore.test.ts`、`useWorkspaceEventBridge.test.ts`、`ChatSessionView.test.ts` 与 `WorkspaceRouteOutlet.test.ts` 覆盖作用域路由、生命周期、replay 去重与分区展示。 |
| question/permission 事件名 `.v2` 别名 | **保留但需协议方确认**。这是当前新 SSE adapter 的公共语义，Wave 4 未修改。 | 与 oc-slimapi 确认别名退役日期后再删，不能在前端单边猜测。 |
| normalizer 的历史 frame 形状容忍 | **保留但需协议方确认**。属于新 state 的防御性输入适配，受“公共行为语义不变”约束。 | 以 v4 服务端 golden frame 证明不再需要后另开变更。 |
| PermissionReply「拒绝并附带消息」 | **风险已接受，不予处置**（2026-08-24 用户裁定）。v5 仅支持标准 deny/reject，不带消息。 | 无——除非用户重新提出需求。 |
| provider 失败 prompt 自动重发 | **风险已接受，不予处置**（2026-08-24 用户裁定）。错误 banner 提供手动 resync 重试，不自动重发失败 prompt。 | 无——除非用户重新提出需求。 |

## Wave 4 验收边界

- 源码中不再存在旧 `api/endpoints`、旧 `sse/connect`、`useMessages`、
  `useTokenStream`、`usePendingCards` 消费者。
- 旧 Markdown 声明包不在依赖中，也没有源码引用。
- `dist/` 不属于本 wave 写域；本次按要求不执行 build/install。
