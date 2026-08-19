# V4-only 纯化方案（全量移除 V2/V3 能力）

> 决策（2026-08-20 用户指令）：生产 sidecar 4.2.0（readiness 9/9），v3 契约冻结终态；客户端删除全部 v2/v3 车道，仅保留 wire=4。旧 sidecar（<4.0）对接场景放弃——协商失败即 fail-closed 错误 UI。
>
> 侦察基线：endpoints.ts 20 处 `mode === 'v2'` 分支；V3_WIRE_VERSION 20 个非测试使用点；ApiMode 传播 10+ 文件（sse/connect、useRecentSessions、useTokenStream、usePendingCards、chat 组件等）；useRecentSessions 三条 legacy 刷新路径（refreshLegacy:457 / directionalRefreshLegacy:541 / loadLegacy）；8 个 v2/v3 describe 测试组；api 层总 2716 行。

## 任务 1：协议与传输层纯化

**Files:** Modify `src/api/protocol.ts`、`src/api/client.ts`（+各自 .test.ts）

- `CLIENT_SUPPORTED_WIRE = [4]`；`V3_WIRE_VERSION` 常量删除；`selectWireVersion` 保留（交集逻辑通用）。
- `SLIMAPI_PROTOCOL_VERSION=2` 常量与 `buildApiHeaders` 的 `X-Slimapi-Version` 头删除；`X-Opencode-Directory` 头逻辑删除（v4 directory 一律 query）；`RESERVED_HEADER_NAMES` 相应收窄。
- `ApiMode` 类型（`'v3' | 'v2'`，protocol.ts:286）删除；消费方签名改无 mode（见任务 3）。
- `ApiRequestOptions.directory` 保留（v4 `?directory=` query 语义）。
- 测试：v2 头/路径用例删除，保留 X-Client-* 归因头断言。

## 任务 2：endpoints.ts 分支清除

**Files:** Modify `src/api/endpoints.ts`（+ .test.ts）

- `detectApiMode`：`available` 含 4 且 `capabilities["4"].globalSessions === true` → `{ selectedWireVersion: 4 }`；否则 fail-closed `ApiError`（code `unsupported_version`，文案「sidecar 不支持 wire=4（需 ≥4.0 且 globalSessions 就绪），无法连接」）。v2 探测、v3 降级线、`legacy fail-closed` 分支全删。
- `selectedWireVersionForMode` 删除 → 请求构造恒 `?v=4`；`modeGet`/`modeWrite`/`modePost` 的 `ApiMode` 参数从签名移除（所有调用点同步更新）。
- v2 catch-all、`legacyPath`、permission v2 路由（`POST /permission/{pid}/reply`）、`X-Opencode-Directory` 分支全删。
- `getSessions`：v2/v3 legacy 形态（roots/start/directory query）删，只保留 v4 global（parent/cursor/archived/search/limit）。**注意**：所有 per-directory 会话消费（FilesTab、会话跳转、目录展开）已走 global+客户端过滤，核实无直接依赖 legacy 形态的调用点（grep 确认）。
- `getSessionStatus`、`getAgents` 等读端点的 v2/v3 双形态收敛为单 v4 形态。
- SSE：`eventsUrl` 的 `wireVersion` 参数删（恒 4）；`wireVersionParam` 调用点收敛。

## 任务 3：composables/组件消费侧纯化

**Files:** Modify `src/composables/useRecentSessions.ts`（+.test.ts）、`src/composables/useSessionList.ts`（+.test.ts）、`src/composables/useTokenStream.ts`、`src/sse/connect.ts`（+.test.ts）、`src/composables/usePendingCards.ts`、`src/views/MainShell.vue`（+.test.ts）及 ApiMode 传播链上的组件

- `isGlobalSessionsMode()` 删除；`useRecentSessions`：`globalMode` ref 与三条 legacy 刷新路径全删，`refresh()` 只走 global 循环，`handleDigest` global-first 分支成为唯一路径（v3 分支删，保留 deleted/status 定点与 changed 定向 upsert）。
- `useSessionList`：`globalV4` 分支转正为唯一 load；legacy load/`discoverChanged` 的 v3 语义删（changed 定向与 status 权威写保留）。
- `useTokenStream`/`connect.ts`：`wireVersion===4` 条件分路简化为唯一路径（`id:` 帧解析激活恒定）；`Last-Event-ID` v3 策略分离代码删。
- 组件层 `mode` prop / `ApiMode` import 清理（MainShell、ChatView、PartCards、ExpandCard 等传播点）。
- 测试：8 个 v2/v3 describe 组删除或重写为 v4 形态；mock 工厂统一 v4 envelope。

## 任务 4（编排者）：终验+发版

- `pnpm build` 零错、`npx vitest run` 全绿、NUL clean、dev 冒烟 200 + **live wire=4 协商成功**（versions 探测 + 页面加载无 unsupported_version）。
- 提交 `refactor(api)!: v4-only——移除 v2/v3 兼容车道`；`pnpm version minor`（4.2.0）+ tag；rsync 部署双入口验收（X-Client-Version 4.2.0）。
- 预期净删 ~1500-2500 行（含测试）。

## 风险与守卫

- **签名破坏传播面大**：modeGet/modeWrite 去 mode 参数会波及全部端点封装调用点——任务 2 内一次性完成，禁止分批留中间态。
- **误删 v4 仍需的 directory query**：`?directory=` 是 v4 契约 §5 正式语义（file 组/expand/单查），与 v2 头、v3-only legacy 形态区分，勿一刀切。
- **测试语义保留清单**：changed 定向 upsert、ETag 304、epoch 恢复、status 权威写——这些是 v4 能力测试，必须全数保留通过。
