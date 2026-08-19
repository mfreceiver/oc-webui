# V3 流量收敛 + digest 能力消费 实施方案 v2

> 目标：消化 sidecar 2026-08-19 权威判定（docs/v4-pending.md §二/§三）与冻结裁决（oc-slimapi commit 989f131，CLIENT_CHANGES.md「消息增量 catch-up 双轨消费」节），把 V3 已交付能力接入前端：ETag 条件请求、digest 内嵌 status 权威化、legacy 定向刷新、turn 边沿近似耗时、消息双轨 catch-up。
> v2 修订：吸收 rev-cgpt 审阅 8 BLOCKER + 2 RISK + 1 NIT（CHANGES_REQUIRED，2026-08-19）：ETag 事务移至 modeGet/raw-Response 接缝且缓存规范化结果、status 数据源改双写 recent、删 60s status 安全网、定向刷新三分支+代次守卫、turn 状态机+messageID 绑定、验收升级为集成级流量判据。
> 流程：rev-cgpt 审阅已回 → 本 v2 吸收后立即实施（用户指示）。

## 全局约束

- 零新依赖；wire=3 不动；`If-None-Match` 为标准头（非被禁的自定义头）；**禁止**手工设置 `Accept-Encoding`。
- 响应带 `Cache-Control:no-store` → 浏览器不自动缓存，ETag 前端自存自注入。
- 定时器白名单（其余禁止）：**当前打开会话的 60s 消息 304 对账（T5，契约必选兜底——覆盖 message.removed 不进 digest 与 SSE 断连两盲区）**、既有 UI 时钟。**不新增 status 轮询**（rev-2 B5：越界且不能正确解决 retry）。
- 已知限制（诚实记录，不掩盖）：digest 永不携带 retry → 健康期 retry 徽标可能陈旧，待 sidecar 后续裁决（记入 v4-pending）。
- 缓存体不可变约定：etagCache 返回调用方的是 `structuredClone` 副本；调用方修改不污染缓存。
- 每任务 TDD；全程 `pnpm build` 零错 + 全量 vitest 绿 + `grep -rlP '\x00' src/` 为空。

## 事实基线（已按 rev-2 核实修正）

- **读端点不走 apiGet**：`getSessions`（endpoints.ts，`async function getSessions`）、`getSessionStatus`（**单数**，非 getSessionStatuses）、`getMessages` 均经 `modeGet(mode, req)`（`async function modeGet`）拿原始 `Response`：v2 走 `apiRequest`（directory 头），v3/v4 走 `bareFetch` + `?v=` + directory query；v2 getSessions 需读 `X-Complete` 响应头定 nextCursor；`!response.ok` 抛 ApiError（**304 落抛错分支**）。
- UI 徽标数据源：MainShell 以 `recent.statuses.value[cardKey(directory, id)]` 喂 StatusSlot（MainShell `selectedStatus` 计算）与 LeftPane `statuses` prop——**recent（useRecentSessions）才是 UI 可见 status store**；useSessionList.statuses 是另一个独立 store。
- useSessionList `load()` 重放 `pendingDigests` 后 `if (digests.length > 0) void refreshStatuses()` **无条件补偿**；`onDigest` 内另有补偿点。`consumeDigest` 已有 watermark 幂等 + turnIncarnation/turn 乐观 busy。
- useRecentSessions.onDigest 现不收 payload（MainShell 调用无参）；`refreshLegacy` 对全部收藏目录循环 `getSessions({directory, roots:true})`；全量刷新有全局 gen + 收藏集签名守卫。
- DigestPayload（protocol.ts）已有 sessionID/directory/messageID/updatedAt/turnIncarnation/turn/changed；sidecar 冻结语义：status 恒字符串 busy/idle；lastError sticky，**busy 且显式 null 才清除**（idle+null 语义 sidecar 未定义，不得假设）；archived/deleted 布尔；digest 无 retry；updatedAt 是 sidecar wall-clock **仅当触发器**（禁止当 keyset 过滤器或比较基准）。
- v4/global 模式：`isGlobalSessionsMode()` 为 true 时 getSessions 构造无 roots/start 的 query（v4 收到会 422）——legacy 定向参数在 global 模式无效。
- MessageRow 定义在 `src/components/chat/ChatMessageList.vue`；assistant footer 在 `src/components/chat/AssistantMessageRow.vue`。

---

## Task 1：ETag 条件请求层（modeGet/raw-Response 接缝）

**Files**: 新建 `src/api/etagCache.ts` + `src/api/etagCache.test.ts`；改 `src/api/endpoints.ts`（modeGet、getSessions、getSessionStatus、getMessages）。

**设计**：

```ts
// src/api/etagCache.ts —— 模块级单例，纯逻辑可测
export interface EtagSnapshot<T> { etag: string; body: T; generation: number }
const MAX_ENTRIES = 64
// key = 最终请求 URL path + 规范化排序 query（含 wire selector ?v= 与 directory 参数或目录头值的等价维度）
export function cacheKey(path: string, query: ReadonlyArray<readonly [string, string]>, directory?: string): string
export function lookup<T>(key: string): EtagSnapshot<T> | null      // 原子快照；返回 structuredClone(body)
export function store<T>(key: string, etag: string, body: T, capturedGeneration: number): boolean
  // generation 守卫：仅当 capturedGeneration 为该 key 当前 generation（lookup 时捕获）才写入；
  // 写入成功 generation++。旧并发 200（captured 过期）被丢弃，禁止覆盖新缓存。
export function invalidate(key: string): void
export function clear(): void   // 测试/降级
```

modeGet 扩展（返回结构体，保持既有调用兼容）：

```ts
interface ModeGetResult { response: Response; matched: EtagSnapshot<unknown> | null }
async function modeGet(mode: ModeInfo, req: ModeGetRequest & { etagKey?: string }): Promise<Response | ModeGetResult>
// 兼容策略：无 etagKey → 返回 Response（现有调用点零改动）；带 etagKey →
//   lookup 命中 → 请求注入 If-None-Match；304 → 不抛错，返回 { response, matched }
//   200 → 返回 { response, matched }（caller 决定 store）
```

**缓存时机=端点规范化之后**（rev-2 B1/B2 核心）：各 endpoint 完成版本归一 + envelope 校验（v2 读 X-Complete、v3 envelope、v4 分页）得到规范化结果（SessionsPage / `Record<string, SessionStatusEntry>` / MessageSkeleton[]）后：
- 200 且 `response.headers.get('ETag')` 非空 → `store(etagKey, etag, 规范化结果, capturedGeneration)`；
- 200 无 ETag → `invalidate(etagKey)`（**必须清旧 entry**，防过期 INM）；
- 304 → 用**该次 lookup 捕获的 matched.body**（该 key 上次已验证的规范化结果）作为返回值——不得二次按 key 查询（防 A-B-A 淘汰后配错 body）；304 且 matched 为 null（缓存被淘汰的竞态）→ 用无 INM 重发一次，仍 304 → 抛 ApiError。

**getMessages 接入**（digest 触发的精拉走此端点即自动 304 化）：etagKey 含 sid + directory 维度。useMessages 的 epoch/refreshSeq 代次闸门不变（304 结果与 200 同形状走同一闸门）。

**验收**：
- T1-C1：etagCache 单测 ≥8 例：key 组成（query 排序后不同的变体互不命中、directory 隔离、wire 隔离）、淘汰、generation 旧写丢弃（乱序 200）、invalidate、clone 不可变。
- T1-C2：modeGet 条件单测（fetch mock，按 symbol 断言）：命中注入 INM；304 返回 matched；304 无 matched 的防御重发；200 无 ETag 清缓存。
- T1-C3：端点集成：getSessions 二次调用请求头含 INM 且上层拿同形 SessionsPage（含 v2 X-Complete 投影后的 nextCursor 保持）；getSessionStatus / getMessages 同理各 1 例。
- T1-C4：`pnpm build` 零错、全量绿。

---

## Task 2：digest status 权威消费（双 store + 补偿门）

**Files**: 改 `src/api/protocol.ts`（DigestPayload 扩字段）、`src/composables/useSessionList.ts`、`src/composables/useRecentSessions.ts`（status 消费）、`src/views/MainShell.vue`（digest 分发传 payload）、相关测试。

**设计**：

1. DigestPayload 追加可选字段：`status?: string; lastError?: unknown; archived?: boolean; deleted?: boolean`。
2. **权威判定**：`status === 'busy' || status === 'idle'`（精确匹配）才算权威帧；未知字符串/缺失 → 旧 sidecar 路径（走补偿），杜绝把噪音当权威。
3. useSessionList.consumeDigest：权威帧 → 写 `statuses.value[sid]`（对齐现役 SessionStatusEntry 投影字段；lastError 三态：`Object.hasOwn(payload,'lastError')` 区分缺失与显式值；**仅 busy+显式 null 清除 sticky**——sidecar 冻结语义；idle+null 不做清除假设）；sid 移出 optimisticBusy。**consumeDigest 返回 boolean**（本帧是否权威覆盖）。
4. **补偿门**：load() 重放与 onDigest 的 `refreshStatuses()` 调用改为 `digests.some(d => !isAuthoritative(d))` 才执行——全权威队列零补偿。
5. **UI 数据源双写**（rev-2 B4 核心）：`recent.onDigest(payload)` 扩展为消费 status：按 `cardKey(payload.directory ?? sidDirectoryCache.get(sid) ?? '', sid)` 写 `recent.statuses`（directory 缺失且 sid 缓存无法解析 → 跳过 status 写，**不触发全量兜底**）。deleted 帧 → 双 store 清除该 key + 从列表移除（见 T3）。MainShell.handleSseFrame 把 payload 传给 recent.onDigest。
6. refreshStatuses 触发面收缩为：初始 load、onResync/recovery、目录/收藏集变更、非权威 digest 帧。**不新增任何 interval**。
7. archived:true → legacy 列表经 T3 定向刷新自然消失（前端过滤未归档）。

**验收**：
- T2-C1：单测：权威 busy 写入且该帧不触发补偿；`Object.hasOwn` 区分 lastError 缺失/显式；busy+显式 null 清 sticky；idle+null 不清（只记录不假设）；未知 status 字符串 → 非权威，补偿保留。
- T2-C2：单测：load() 重放全权威队列 → 零 refreshStatuses；混合队列 → 恰一次。
- T2-C3：**MainShell 集成**（rev-2 要求 UI 级）：喂 digest(status:'busy') → LeftPane/StatusSlot 可见徽标变 busy（断言 DOM/props，非内部 ref）；idle → 复原。
- T2-C4：deleted 帧：sessions 列表移除 + recent.statuses 清 key（MainShell 级断言）。
- T2-C5：build 零错、全量绿。

---

## Task 3：legacy 定向刷新（三分支 + 代次守卫）

**Files**: 改 `src/composables/useRecentSessions.ts`、`src/views/MainShell.vue`、测试。

**设计**：

1. MainShell.handleSseFrame：`recent.onDigest()` → `recent.onDigest(payload)`。
2. onDigest(payload) **三分支**（rev-2 B6 核心，防非收藏帧放大 22 请求）：
   - `isGlobalSessionsMode() === true` → 不进定向逻辑，保持现有 global refresh 语义（绝不带 directory/roots 定向参数）。
   - `payload.directory ∈ 收藏目录` → 定向刷新：仅 `getSessions({directory, roots:true})`，替换 fullMerged 中该目录键（normalizeDirKey）条目；per-directory 5s trailing 节流（`Map<dir, timer>`）。statuses 不重拉（T2 已权威化）。
   - `payload.directory` 为**已知非收藏目录**（在已加载 directories 集内但未收藏）→ **零请求忽略**。
   - directory 缺失且 sid→directory 缓存无法解析 → 节流后全量兜底（现状行为）。
3. **代次一致性**（rev-2 R1）：定向请求捕获当前全局 gen + 收藏集签名；落地时两者任一变化 → 丢弃。全量 refresh 启动时：取消全部 per-dir timer、bump gen（在途定向失效）。scope dispose 清理全部 timer。
4. 每次局部落地从新 fullMerged **原子重派生** sessions top-N / projectGroups / activityByKey；failedDirs 只增删目标目录。
5. `deleted:true` → fullMerged 直接移除 + 重派生（免拉）；archived → 走定向重拉。

**验收**：
- T3-C1：收藏目录 A digest 风暴 5s 窗口仅 1 次且 URL 只含 directory=A；目录 B 零请求。
- T3-C2（rev-2 改写）：三分支各 1 例——已知非收藏目录**零请求**；缺 directory 才全量；global 模式不发 directory/roots 定向请求。
- T3-C3：定向晚于全量到达被丢弃；收藏集切换后旧定向失效；A/B 目录乱序各自正确落地。
- T3-C4：定向失败进 failedDirs（仅该目录）、成功照常；deleted 后 top-N 补位重派生。
- T3-C5：MainShell 集成：digest 带 directory → LeftPane 项目分组数据更新。
- T3-C6：build 零错、全量绿。

---

## Task 4：turn 边沿状态机（messageID 绑定）

**Files**: 新建 `src/composables/useTurnEdges.ts` + 测试；改 `src/components/chat/ChatMessageList.vue`（MessageRow 扩可选字段）、`src/components/chat/AssistantMessageRow.vue`（footer）、`src/components/chat/ChatView.vue`（消费投影）、`src/views/MainShell.vue`（digest 分发 + resync 钩子）。

**设计**：

```ts
// 模块单例。状态机（rev-2 B7/B8 核心）：
// openTurn[sid] = { incarnation, turn, startedAt, messageID? }
// - busy 帧：仅当 (incarnation, turn) 单调前进才开新边沿；同 (incarnation,turn) 重复 busy 不重置 startedAt；
//   迟到的旧 (incarnation,turn) busy 丢弃（watermark 比较）。
// - idle 帧：必须匹配当前 open turn 才关闭；关闭结果存 closedTurns（key = `${sid}\0${messageID}`，
//   digest 无 messageID → 不入表、不显示）；durationMs = updatedAt - startedAt。
// - 非有限时间戳、endedAt < startedAt（负耗时）→ 丢弃。
// - reset(sidPrefix?) / dispose()：resync / sidecar epoch 变化 → 清全部 openTurn（closedTurns 保留，
//   已完成计算有效）；shell 销毁 → 全清。
export function onDigestTurnEdge(payload: DigestPayload): void
export function getClosedTurn(sid: string, messageID: string): { startedAt: number; endedAt: number; durationMs: number; incarnation?: number; turn?: number } | null
export function resetTurnEdges(): void
export function disposeTurnEdges(): void
```

接线：MainShell.handleSseFrame 的 session.digest 分支调用 `onDigestTurnEdge(payload)`；onResync/epoch 变化路径调 `resetTurnEdges()`。ChatView 投影：对 assistant 行查 `getClosedTurn(sid, row.id)`，**messageID 精确匹配才**在 footer 显示 `hh:mm · 耗时 XhYmZs`（格式化复用现役工具：<1min 显 `Xs`，<1h 显 `XmYs`，否则 `XhYmZs`）；无匹配不显示、不挂到「最后一条」（rev-2 B8：idle 先于新消息落地时不暂挂旧消息）。历史加载无边沿记录 → 不显示（不虚构）。busy 期 RunningPill 现状不变。

**验收**：
- T4-C1：状态机单测：重复 busy 不重置 start；迟到旧 busy 丢弃；idle 匹配当前 turn 才关；idle 重放（无 open turn）忽略；非有限/负耗时丢弃；跨 sid 隔离；reset 清 open 留 closed。
- T4-C2：ChatView/列表测试：busy→idle（带 messageID）后该 assistant 行 footer 含耗时；idle 先于消息落地 → 不显示在任何行；连续两轮各自保留耗时；其他会话帧不污染当前 footer。
- T4-C3：build 零错、全量绿。

---

## Task 5：消息增量 catch-up 双轨（sidecar 冻结裁决，必选）

**Files**: 改 `src/composables/useMessages.ts`（对账 timer + 失效重置）、`src/views/MainShell.vue`（接线）、测试。

**设计**（按 CLIENT_CHANGES.md「消息增量 catch-up 双轨消费」逐条）：

1. **快路径**（既有行为 + T1 自动化）：msgView.onDigest（按 sessionID 过滤仅当前会话）触发 `getMessages` → T1 已使该端点 304 化，未变 ≈0 body。digest 水位仅当触发器（现语义已合规，不引入比较基准）。
2. **兜底路径**：当前打开会话启动 60s interval 对 `getMessages({sid})` 条件对账（304 未变 / 200 拿新列表——**覆盖 message.removed 不进 digest 与 SSE 断连窗口两盲区**）；切会话/组件卸载 → 清 timer 换绑。
3. **失效重置**：收到 `resync` 或检测 sidecar epoch 变化 → 本地消息视图无条件全量重拉一次（既有 refreshImmediate 链路），ETag 缓存清 `messages:{sid}` key。
4. 深页就地编辑（revert/edit）的 contentFingerprint 逐条比对：**本轮不做**（记录为后续项），兜底对账只覆盖首页 50 条。

**验收**：
- T5-C1：单测（fake timers）：打开会话 → 60s 对账恰发 1 次带 INM 的 getMessages；304 → 视图零变更零重排；200 → 走既有代次闸门落地。
- T5-C2：切会话/卸载清 timer；resync → 无条件全量重拉一次 + ETag key 失效。
- T5-C3：build 零错、全量绿。

---

## Task 6：终验与部署（编排者执行）

build + 全量 vitest + NUL 检查 + dev 冒烟；**请求级流量验收**（rev-2 R2）：vitest 集成用例统计同一 digest 风暴下 sessions fanout（收藏目录数 N → 预期 ≤1 请求/5s 窗）、status 调用数（初始 1 + 非权威帧）、messages 304 命中时响应 body bytes 断言（mock 层面）。rsync + 双入口 200；提交（conventional 中文，含流量动机）；**次日日志复测判据**：sessions 请求数较 11,930/天基线下降 ≥70%、sessions/status 从 2,041/天降至 <300、304 占比 >60%——未达阈值即回退排查（条件写入提交信息）。

## 执行切分

- **fixer-A**：Task 1（写域=src/api/）。
- **fixer-B**：Task 2 → 3 → 4 → 5 串行（写域=src/composables/ + src/api/protocol.ts + src/views/MainShell.vue + src/components/chat/；与 A 仅 protocol.ts 名义相邻——A 不改 protocol.ts，无实际冲突）。
- 并行派发（写域不交）；Task 6 编排者收口。
