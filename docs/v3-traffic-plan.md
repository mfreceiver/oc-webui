# V3 流量收敛 + digest 能力消费 实施方案

> 目标：消化 sidecar 2026-08-19 权威判定（docs/v4-pending.md §二/§三），把 V3 已交付但前端未消费的能力接入：ETag 条件请求、digest 内嵌 status、legacy 定向刷新、turn 边沿近似耗时。
> 依据：sidecar 日志（sessions 11,930 次/天 upIn 69.4MB；sessions/status 2,041 次 downOut 45.2MB 负节省）。
> 流程：本方案 → rev-cgpt 审阅 → 吸收后立即实施（用户 m00377 指示）。

## 全局约束

- 零新依赖；wire=3 不动（不新增 `?v=` 值）；SSE 帧消费全部防御性（字段缺失=现状行为）。
- `If-None-Match` 是标准 HTTP 头，不算被禁的「自定义请求头」；**禁止**手工设置 `Accept-Encoding`（sidecar 304 判定是 coding-specific 单候选，fetch 自动管理即安全）。
- 响应带 `Cache-Control:no-store` → 浏览器不自动缓存，ETag 必须前端自存自注入（本方案核心）。
- 不引入周期轮询；唯一允许的定时器=SSE 降级期的 status 安全网（T2）与既有 UI 时钟。
- 每任务 TDD：先测后码；全程 `pnpm build` 零错 + 全量 vitest 绿 + `grep -rlP '\x00' src/` 为空。

## 事实基线（已核查）

- `src/api/client.ts:129` apiRequest（fetch GET 封装，network→ApiError）；`:149` apiGet：`!response.ok` 抛错后 JSON 解码——**304 会落进抛错分支，需新通道**。
- 请求头由 `buildApiHeaders`/`mergeRequestHeaders` 统一（含 `x-slimapi-version`、可选 `X-Opencode-Directory`）→ ETag 缓存键必须含 path+directory 头值。
- `src/api/protocol.ts:427` DigestPayload 已有 `sessionID/directory/messageID/updatedAt/turnIncarnation/turn/changed`；**缺** sidecar 已输出的 `status/lastError/archived/deleted`。
- `src/composables/useSessionList.ts` consumeDigest：已做 watermark 幂等+乐观 busy（turnIncarnation/turn 到达即 optimisticBusy+refreshStatuses 补偿）——status 权威化后可跳过补偿。
- `src/composables/useRecentSessions.ts:426` refreshLegacy：对所有收藏目录循环 `getSessions({directory,roots:true})`（22 目录=22 请求/refresh）；onDigest 目前**不收 payload**（MainShell `recent.onDigest()` 无参），5s trailing 节流后全量循环。
- digest 无 `retry`（上游 SSE 只发 busy/idle）；初始快照仍需一次 status 调用。

---

## Task 1：ETag 条件请求层（api 层）

**Files**: 新建 `src/api/etagCache.ts` + `src/api/etagCache.test.ts`；改 `src/api/client.ts`、`src/api/endpoints.ts`（getSessions / getSessionStatuses 接入）。

**设计**：

```ts
// src/api/etagCache.ts —— 模块级单例，纯逻辑可测
export interface EtagEntry<T> { etag: string; body: T; at: number }
const MAX_ENTRIES = 64
// key 规范化：path（含 query）+ '\0' + directory 头值（可空串）
export function cacheKey(path: string, directory?: string): string
export function getEtag(key): string | null
export function getCachedBody<T>(key): T | null   // miss 返回 null
export function store<T>(key, etag, body): void   // 超限按插入序淘汰最旧（Map 迭代序）
export function invalidate(key?): void            // 无参=清空（测试/降级用）
```

client.ts 新增（不动 apiGet 签名，所有现存调用方零感知）：

```ts
export interface ConditionalGetResult<T> { notModified: false; body: T } | { notModified: true; body: T }  // 304 也返回 body（缓存体）
export async function apiGetConditional<T>(
  path: string,
  opts: ApiRequestOptions & { etagKey?: string },  // etagKey 缺省 = 不参与条件请求（纯透传）
): Promise<ConditionalGetResult<T>>
```

逻辑：`opts.etagKey` 存在且 getEtag 命中 → 注入 `If-None-Match`；200 → 读 `response.headers.get('ETag')`，有则 store（body 解码后），无 ETag 则不缓存但正常返回；304 → 返回缓存体（防御：304 且缓存体缺失 → 视为错误重发一次不带 INM 的请求，仍 304 → 抛 ApiError）。网络/非 2xx 语义与 apiGet 完全一致。

endpoints.ts：`getSessions`（v2/v3 legacy 分支与 v4 分支统一走 apiGetConditional，etagKey=`sessions:{query规范化}`）与 `getSessionStatuses`（`statuses:{directory或global}`）接入。**messages 本任务不动**（95% 流量在前两者；messages 涉及 useMessages 代次闸门，风险不对称，留后续）。

**验收**：
- T1-C1：etagCache 单测（key 规范化含 directory、淘汰、invalidate）≥5 例。
- T1-C2：apiGetConditional 单测（fetch mock）：200 存 ETag→二次调用请求头含 If-None-Match→304 返回缓存体→notModified:true；无 ETag 响应透传不缓存；304 无缓存体的防御重发。
- T1-C3：getSessions/getSessionStatuses 集成测试：两次调用第二次请求带 INM（mock 断言头），上层拿到同一 body 形状（对调用方透明）。
- T1-C4：`pnpm build` 零错、全量绿。

---

## Task 2：digest 内嵌 status 权威消费（砍 status 补偿拉取）

**Files**: 改 `src/api/protocol.ts`（DigestPayload 扩字段）、`src/composables/useSessionList.ts`、相关测试。

**设计**：

```ts
// protocol.ts DigestPayload 追加（全部可选，缺省=旧 sidecar 现状兜底）：
status?: string            // sidecar 恒字符串 'busy' | 'idle'
lastError?: unknown        // sticky；busy 时显式 null 清除（对齐 SessionStatusEntry.lastError 形状）
archived?: boolean
deleted?: boolean
```

useSessionList.consumeDigest 增强：
1. `payload.status === 'busy' | 'idle'` 到达 → **权威写** `statuses.value[sid]`（合并既有 turnIncarnation/turn 投影；lastError 按 sticky 语义覆盖：busy+显式 null → 清除，否则保留/更新）；sid 从 optimisticBusy 移除（权威落地）。类型对齐现役 `SessionStatusEntry`（实现前先读 protocol.ts 中该类型，字段名以现役为准，勿发明）。
2. digest 带 status 的帧 → **不触发** refreshStatuses 补偿（现有「digest 到达→补偿 status」链路仅对无 status 字段的帧保留——兼容旧 sidecar）。节流/缓冲窗口逻辑不变。
3. refreshStatuses 触发面收缩为：初始 load、onResync/recovery、目录/收藏集变更、**SSE 降级安全网**（新增：`sse` 状态非 connected 时启动 60s interval 拉 status，恢复 connected 即停并清 timer——SSE 健康期零 status 调用；retry 徽标在此兜底，因 digest 不携带 retry）。
4. `deleted:true` → 从 sessions.value 移除该 sid；`archived:true` → 保持现状（legacy 列表前端过滤未归档，digest 驱动该目录定向刷新后自然消失）。

**验收**：
- T2-C1：单测：digest(status:'busy') 写入权威 busy 且不调度 status 补偿；digest(status:'idle', lastError:null) 清 sticky 错误；无 status 帧（旧 sidecar）行为=现状（补偿保留）。
- T2-C2：单测：SSE connected 全程无 status 请求（fake timers 断言零 fetch）；SSE 断开→60s 安全网发起；重连→停。
- T2-C3：deleted 帧移除条目单测。
- T2-C4：build 零错、全量绿。

---

## Task 3：legacy 定向刷新（digest.directory 增量收敛）

**Files**: 改 `src/composables/useRecentSessions.ts`、`src/views/MainShell.vue`（digest 帧传 payload）、测试。

**设计**：

1. MainShell.handleSseFrame：`recent.onDigest()` → `recent.onDigest(payload)`（传帧）。
2. useRecentSessions.onDigest(payload)：
   - `payload.directory` ∈ 收藏目录 → **定向刷新**：仅 `getSessions({directory, roots:true})` 该目录，替换 fullMerged 中该目录键（normalizeDirKey）的条目、重排序；per-directory 5s trailing 节流（Map<dir, timer>）。statuses 不重拉（T2 digest.status 已权威化；该目录其他 sid 状态沿用缓存）。
   - `payload.directory` 缺失或不属于收藏集 → 现行为（全量 refresh 节流）。
   - 初始加载/resync/收藏集变更 → 全量 refreshLegacy 不变。
   - `deleted:true` 帧定向路径下直接从 fullMerged 移除（免拉）；archived 变更仍走定向重拉（需服务端列表排除）。
3. partial/failedDirs 语义：定向刷新失败 → 该目录进 failedDirs（复用现役提示条），不清全列表。

**验收**：
- T3-C1：单测：收藏目录 A 的 digest 风暴 5s 窗口内只发 1 次且仅 `directory=A` 的 getSessions（fetch mock 断言 URL 参数），目录 B 不被拉。
- T3-C2：单测：非收藏目录/无 directory 帧走全量路径（现状回归）。
- T3-C3：单测：定向刷新失败进 failedDirs、成功目录照常落地。
- T3-C4：MainShell 集成测试：digest 帧携带 directory 时 LeftPane 项目分组数据更新（链路级）。
- T3-C5：build 零错、全量绿。

---

## Task 4：turn 边沿近似耗时（LLM 消息 footer 权威化）

**Files**: 新建 `src/composables/useTurnEdges.ts` + 测试；改 `src/components/chat/ChatView.vue`（消费投影）。

**设计**（诚实近似，历史消息不虚构）：

```ts
// 模块单例。边沿定义（sidecar 判定给出的近似路径）：
// busy 边沿：digest(status:'busy', turnIncarnation, turn, updatedAt) → turnStart[sid] = {incarnation, turn, startedAt: updatedAt ?? Date.now()}
// idle 边沿：digest(status:'idle', updatedAt) → closeTurn(sid)：durationMs = updatedAt - startedAt
//   lastTurn[sid] = {startedAt, endedAt: updatedAt, durationMs, incarnation, turn}；清 turnStart[sid]
// incarnation/turn 变化即新 turn（防 stale busy 覆盖）；防御：字段缺失不记录
export function onDigestTurnEdge(payload: DigestPayload): void
export function getLastTurn(sid): { startedAt:number; endedAt:number; durationMs:number; incarnation?:number; turn?:number } | null
```

ChatView：当前会话收到 idle 边沿后，将 `getLastTurn(sid)` 附到**最后一条 assistant 消息**的 footer 投影（MessageRow 增可选 `turnEndedAt/turnDurationMs`；footer 显示 `hh:mm · 耗时 XhYmZs`，格式化复用现役时间工具，<1min 显 `Xs`，<1h 显 `XmYs`，否则 `XhYmZs`）。历史加载无边沿记录 → 不显示耗时（维持 `—` 语义），**不回填不推测**。流式中（busy 期）沿用 RunningPill 现状。

**验收**：
- T4-C1：useTurnEdges 单测：busy→idle 成边沿（durationMs=updatedAt 差）；incarnation 变化重开边沿；字段缺失静默；跨会话 sid 隔离。
- T4-C2：ChatView 投影测试：喂 digest busy→idle 后最后一条 assistant 行 footer 含耗时；历史路径（无 digest）footer 不含。
- T4-C3：build 零错、全量绿。

---

## Task 5：终验与部署（编排者执行）

build + 全量 vitest + NUL 检查 + dev 冒烟 + rsync + 双入口 200；git status/diff 复核后提交（提交信息 conventional 中文，含流量动机）；复测观察留给用户次日日志。

## 执行切分

- **fixer-A**：Task 1（api 层，写域=src/api/）。
- **fixer-B**：Task 2→3→4 串行（写域=src/composables/ + protocol.ts + MainShell.vue + chat/；protocol.ts 与 Task 1 无重叠——T1 只动 client.ts/endpoints.ts）。
- 两 fixer 并行（写域不交）；Task 5 编排者收口。
