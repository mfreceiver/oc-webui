# oc-webui × oc-slimapi v4.12.0（修订六）协议适配优化方案

> 状态：rev-2 修订稿（按 rev-1 评审意见修订，待复审）
> 日期：2026-08-23
> 输入契约：`oc-slimapi/docs/specs/v4-contract.md` 修订六（§3.1 / §7.4 / §7.5 / §7.7）+ `oc-slimapi/docs/specs/CLIENT_CHANGES.md` 修订六消费指引 + 4.5.0 F-001
> 前提：**无兼容包袱**（v4-only 窗，`CLIENT_SUPPORTED_WIRE = [4]`，`src/api/protocol.ts:227`）——v2/v3 历史语义代码可直接移除
> rev-2 变更摘要：G3 补首 delta 状态机；G4 重设计（candidate 全覆盖 / handover 门 / dirty-trailing 在途 / directory / 代次 fencing / `time.end != null`）；G5 键域改 `(mid,pid)` 且仅 delta 消费；G6 缩减为诊断 + 能力门控源；G1 加 tokenFrameSeq 能力门控；批次全串行 + 写域扩充。

---

## 0. 背景与目标

oc-slimapi v4.12.0（修订六）已发布，token 流协议三项结构性变化：

1. **token 帧 payload `seq`**：`message.part.delta` / `message.removed` / `resync{token_memory_limit}` 三帧集合带原子序号（与 SSE `id:` 末段同源同值）；per `(epoch, sessionID)` strict `>` 消费。
2. **`token_memory_limit` 恢复协议 v2（advisory resync）**：流不终止、可重放、客户端零专用恢复动作；被逐 part 终态经 revision 收敛通道（REST 合并规则）。
3. **终态收口五步算法**：revision 变化 → `?since` 定位 → unfinished `streamOwned` part → `/full` → `time.end != null` 判定收口/保留 live。

目标：oc-webui 对齐上述协议，移除 v2/v3 历史死代码，补齐收口与去重机制。

---

## 1. 现状调研结论（两轮 explorer + 主 agent 定点复核 + rev-1 源码复核）

### 1.1 token 流链路（useTokenStream）

- 连接：`src/composables/useTokenStream.ts:406-474` `run()`——fetch + ReadableStream；`?v=4`；代次 fencing（gen）；Last-Event-ID 跨连接持久（`:177`），重连自动携带。
- 帧处理管线：`makeFrameHandler`（`:246-387`）→ `noteFrame` → `replayDedup.admit`（B5b-2 `(epoch,seq)` strict `>` 去重，`src/sse/replay.ts:141-185`；**`admit` 内部已处理 meta epoch 镜像**——rev-1 纠正：token 流 meta 的 epoch 消费已内置于 admit 前置，无公开 `observeMetaEpoch`）→ switch 分发。
- **唯一设置 `liveMessageID` 的路径 = snapshot 分支**（`:261-295`，rev-1 实证）：delta 分支（`:296-310`）要求 `mid === liveMessageID.value`（初始 null）——**删除 snapshot 而不补首 delta 建立逻辑 = 全部 v4 delta 被丢弃**。
- resync 分档（`:320-380`）：`session_idle` → `liveDone=true` + `onSessionIdle()`；`token_memory_limit` → freeze + clear + 清游标 + **断连重连** + `onMemoryLimit`；其余 → freeze + clear + 清游标 + `onResync`。
- snapshot 族处理（`:261-295`）：**v4 结构性不发布，死代码**（含 truncated——v4 >1MiB 无信号帧）。
- `partEventRevision`：**未消费**（sidecar delta 帧逐帧携带：`oc-slimapi/src/oc_slimapi/sse/tokenstream/frames.py:81/100`；**`message.removed` 帧无该字段**——rev-1 纠正）。
- token 流 `slimapi.meta`：仅活性统计（default 分支），不解析 capabilities/seqBase。
- live 累积：`liveParts: Map<partID, text>`（`:112`）按首达序拼接 `liveText`；`liveMessageID`/`liveDone`/`frozenLive`/`freezeEpoch`。
- 终态：**无 `streamOwned` 概念、不读 `time.end`、无 per-part `/full` 收口**。

### 1.2 控制面链路（digest/revision/对账）

- `messagesRevision` **已消费且合规**：`useMessages.ts:1673-1690` `onDigest`——per-instance `lastSeenRevision`（`:318`），`payload.sessionID === sessionId.value` 前置过滤（`:1679`，跨 sid 三条款合规）；resync/清会话复位 `-1`（`:1696/:1750`）。
- `?since` 差分状态机**已实现**：`fetchDelta()`（`useMessages.ts:1433-1522`）——增量/全量 reset/竞争降级/400 熔断/DEGRADED；syncTokens LRU cap 8；60s fallbackTick 兜底。**但 revision 触发在 `NO_TOKEN`/`DEGRADED`/token 失效/恢复/session idle 等状态走全量刷新路径**（rev-1 纠正：candidate 不能只挂差分）。
- thin 路由 ETag / `file/raw` / q/p 直推：均已接入。
- **G7 缺陷**：`usePendingCards.ts:51-55` `RESOLVE_TYPES` 含幽灵帧名 `permission.resolved`/`permission.v2.resolved`——rev-1 源码裁决成立：`oc-slimapi/src/oc_slimapi/sse/hub_types.py:132-147` 实际集合 = `permission.replied`/`permission.v2.replied`；`global_hub.py` 无 `.resolved` publisher。`normalize()` 已剥 `.v2` 段 → 生产集合保留基础名 `permission.replied` 即可。MainShell 已泛化转发 permission 事件（rev-1：通常无需生产逻辑改动，仅核对）。
- 现有 handover：`ChatView.vue:1396-1418` + `handover.ts`——仅 `liveDone + liveInList + freshIds` 交接；**skeleton 不含 part `time`，不能证明 part 终态**（rev-1 阻断项 3）。

---

## 2. 差距清单（G1–G7，rev-2 修订定级）

| # | 差距 | 定级 | 摘要 |
|---|---|---|---|
| G1 | `token_memory_limit` 恢复协议 v2 未对齐 | **P1** | 现断连重连 + 清态（`useTokenStream.ts:338-354`）→ 应 advisory 零动作；**rev-2：加 `tokenFrameSeq` 能力门控降级分支**（不依赖运行版本假设） |
| G3+G3a | snapshot 族死代码 + **首 delta 状态机缺失** | **P1** | v4 无 snapshot；删除后必须由 delta 建立 live 所有权（rev-1 阻断项 1） |
| G4 | 终态收口五步算法未实现 | **P1** | streamOwned / `time.end != null` / per-part `/full` 收口 / handover 门 / 在途竞态（rev-1 阻断项 2/3/4） |
| G7 | 权限决议帧幽灵名 | **P1** | `RESOLVE_TYPES` 匹配从未上 wire 的 `.resolved` → 真实名 `permission.replied`（rev-1 裁决通过） |
| G5 | `partEventRevision` strict `>` 去重未实现 | P2 | 键域 `(mid,pid)`（rev-2 修正）；**仅 delta 帧消费**（removed 无该字段） |
| G6 | token 流 `slimapi.meta` 未解析 | P2 | **rev-2 缩减**：仅诊断状态（tokenFrameSeq/seqBase）+ G1 门控源；epoch 已由 `admit` 处理，不重复解析、不改 `replay.ts` |
| G2 | payload `seq` 连接账本 | P3（不实施+合同测试） | id 去重等价覆盖；rev-2：补可选合同测试固定等价性 |

**不处理项**：`MainShell` 的 `connected` 帧处理（与 resync 共用恢复路径，低风险）；`watermark.ts` 旁路（simplify 批次）。

---

## 3. 修复设计（rev-2）

### 3.1 G7 — 权限决议帧名修正（最小改动）

1. `src/composables/usePendingCards.ts:51-55` `RESOLVE_TYPES`：`permission.resolved` → `permission.replied`（唯一替换；v2 名经 `normalize()` 剥段后同命中；幽灵名从未上 wire 无兼容需求）。
2. `MainShell.vue:975-1038`：仅核对 permission 决议路由（rev-1：已泛化转发，预计零改动）。
3. 测试（`usePendingCards.test.ts`）：既有 `.resolved` 用例（`:392-464/:635` 区域）改真实帧名；**新增反向测试**：`permission.resolved`/`permission.v2.resolved` 帧必须被忽略（防幽灵名回归）。

### 3.2 G3+G3a — snapshot 移除 + 首 delta 状态机

**删除**：`case 'message.part.snapshot'`（`:261-295`）；`truncatedParts`/`liveTruncated` 状态及 ChatView 消费点（v4 >1MiB 无信号帧——`budgets.py::_reserve` 丢弃 + drop_part，客户端表现 = 增量静默停止，由 G4 revision 对账收口）。

**新增首 delta 状态机**（delta 分支重写，语义对齐现状 snapshot 的 mid 切换行为——触发帧从 snapshot 换成 delta）：

```
delta(mid, pid, text) 通过 replayDedup.admit 后：
  A. liveMessageID === null → adopt：liveMessageID = mid
     + resetForNewMessage()（清 liveParts / frozenLive / 收口标记 / G5 账本）
     + 应用 delta
  B. mid === liveMessageID → 应用 delta（truncated 逻辑已随 G3 删除）
  C. mid !== liveMessageID（非 null）→ adopt 新 mid + reset + 应用
     （= 新消息开始；见下述安全性论证）
```

**mid 切换 adopt 的安全性论证**（写入代码注释）：
- SSE 是 TCP 保序流 + `replayDedup` 按 `(epoch,seq)` strict `>` 拦截重放/迟到重复帧——到达业务分发的 delta 序列与服务端发布序一致；
- 上游同 session 内 assistant 消息串行生成（一代 turn 一条），不存在两条消息 delta 交错发布；
- 因此「mid 变化的 delta」只能是有序的新消息开始，adopt + reset 安全；乱序/重放场景已被 admit 层挡在业务分发之前。

**`message.removed` 分支不变**（mid 匹配清 live / 清冻）。

**测试**（`useTokenStream.test.ts`）：
- 首个 delta（null → adopt）建立 `liveMessageID` + 文本应用 + `active=true`；
- 同 mid 后续 delta 追加；
- mid 切换（A→B）：B 首 delta → reset + adopt B + A 旧文本清除；
- replay 重放的 A 旧帧（同 `(epoch,seq)` 或更低 seq）被 `admit` 拦截——联动断言 mid 不回退；
- 相同 partID 跨消息复用：mid 切换 reset 后同 pid 属新消息（天然正确，显式用例钉死）；
- snapshot 帧（若到达）落入 default 安全跳过——v4 结构性不发布，防御性验证。

### 3.3 G6（缩减）— meta 诊断状态 + G1 门控源

`useTokenStream.ts` 新增 `case 'slimapi.meta'`（在 default 前拆出）：
- 解析 `data.capabilities?.tokenFrameSeq === true` → `tokenFrameSeqActive.value = true`；缺键/非 true → `false`。
- 解析 `data.seqBase`（number）→ 诊断 ref（可选）。
- **不解析 epoch**（rev-1 纠正：`admit` 已内置处理，重复提交有反效果）；**不改 `replay.ts`**。
- **连接重置**：每次新连接（`startConnection`）将 `tokenFrameSeqActive` 重置为 `false`，以本连接 meta 为准（防上次连接能力继承——rev-1 建议）。
- meta 不进业务分发（维持现状）。

### 3.4 G1 — `token_memory_limit` 协议 v2（能力门控）

`useTokenStream.ts:332-354` 分支重写：

```
resync{token_memory_limit} 到达：
  if tokenFrameSeqActive（4.12.0 接线形态——本连接 meta 已通告）：
    协议 v2：不 freeze、不 clear、不清游标、不断连重连；
    liveParts 原样保留（含被逐 part 已累积文本——渲染连续）；
    opts.onMemoryLimit?.()（轻量通告语义）；
    return（继续按 seq 规则消费后续帧——未驱逐 part 增量流不中断）
  else（缺键 = 旧栈形态，帧无 seq、无重放承诺）：
    保留现行降级分支：freezeLive + freezeEpoch 翻代 + clearLive +
    游标双清 + 断连重连（不可信续传的自保）
```

**消费侧**（`ChatView.vue` `onMemoryLimit` 回调，约 `:728`）：
- 门控 true 路径：移除 `syncAfterBarrier('memory-limit', …)` 权威全量读（契约：零专用恢复；REST 对 live part 非权威）；改为轻量 session 级 UI 提示（无 part 身份不可定向——契约明确）；**连带清理** `SyncBarrierKind='memory-limit'` 类型与相关注释/死分支。
- 门控 false 路径（旧栈降级）：维持现 barrier 行为。
- 兜底不变：`session_idle` 权威终稿（经 3.5 扩展为终态检查）覆盖「被逐 part 永不产生 part.updated」场景（契约：收敛有界，sid idle 则 terminal 对账覆盖）。

**测试**：
- 门控 true：连接（meta 含 tokenFrameSeq）→ `resync{token_memory_limit}` → 连接不断（无新 fetch）/ `liveText` 不清 / `lastEventId` 保留 / `onMemoryLimit` 上抛一次；后续其它 part delta 继续应用。
- 门控 false：现行为用例保留（改名为降级分支用例）。
- meta 缺键重置：先连 4.12.0 栈再连旧栈（mock meta 无键）→ 门控 false。

### 3.5 G4 — 终态收口五步算法（rev-2 重设计）

#### 3.5.1 useTokenStream：streamOwned 状态 + settlePart

- 新增 `unsettledParts: Set<partID>`：首 delta 建立 part 时加入；`settlePart` 移除；`resetForNewMessage`/`clearLive` 全清。
- 暴露 `hasUnsettledParts(): boolean`。
- `settlePart(mid: string, partID: string, authoritativeText: string): boolean`：
  - mid 不匹配当前 `liveMessageID` → return false（stale，不应用）；
  - pid 不在 `liveParts` → return false；
  - 已 settled → return true（幂等）；
  - 覆盖 `liveParts.set(pid, authoritativeText)` + settled 标记 + `syncLiveText()`；
  - **已 settled 的 part 后续 delta 不再应用**（收口后丢弃——权威文本已安装）。
- **handover 门扩展**（`src/components/chat/handover.ts` + `ChatView.vue:1396-1418`，rev-1 阻断项 3）：
  - 交接条件 = 现有条件（`liveMessageID && liveInList && evidence`）**且** `liveDone` 分支下：
    - `!hasUnsettledParts()`（全部收口）**或** `idleTerminalChecked`（session_idle 权威终稿已完成终态检查——逃生门，见 3.5.3）；
  - 未 liveDone 时维持现状（不交接）。

#### 3.5.2 useMessages：candidate 全覆盖挂点

- 新增可选回调 `opts.onAuthorityCandidate(mids: string[])`（默认 no-op；`useMessages` 不依赖 token 层，分层不变）。
- **挂点 = 所有完成权威写的路径**（rev-1 阻断项 2）：
  1. `fetchDelta` → `deltaPage`（增量 upsert 后，mids = 本批 items 的 mid）；
  2. `fetchDelta` → `resetPage`（全量 reset 后，mids = 全量 items 的 mid）；
  3. 全量 `refresh` / `refreshImmediate`（含 session_idle 权威终稿）成功后；
  4. `resyncRecovery` 首页落地后；
  5. 实施时确认统一权威写入口（如 `publishAuthorityWrite` 一类内部函数）——若存在则在统一出口回调，天然全覆盖；否则按上述路径逐点挂。
- 保守语义：多回调 mid 无妨——ChatView 侧只对 `mid === liveMessageID` 且 `hasUnsettledParts()` 生效。

#### 3.5.3 ChatView 协同：/full 终态检查（dirty/trailing + fencing）

```
onAuthorityCandidate(mids):
  if token.liveMessageID ∈ mids && token.hasUnsettledParts():
    scheduleFullRead(token.liveMessageID)

scheduleFullRead(mid):            // 单请求在途 + dirty/trailing（rev-1 阻断项 4）
  if inFlight[mid]: dirty[mid] = true; return
  if !directory.value: return     // directory fail-closed（rev-1 重要项 1）
  inFlight[mid] = true; dirty[mid] = false
  捕验 = { sid: sessionId.value, directory: directory.value, gen: ownershipGen }
    // ownershipGen：useTokenStream 现有代次（resetForNewMessage/clearLive 翻代）
  getMessageFull(directory, sid, mid)   // 复用 endpoints.ts 既有函数（带 directory）
    .then(resp => {
      if 捕验任一不符（切 sid / directory 变 / 代次翻）→ 丢弃（stale，rev-1 重要项 2）
      else 逐 unsettled pid：
        /full 同 (messageID, partID) 存在且 part.time?.end != null
          → token.settlePart(mid, pid, partText ?? '')   // nullish 判定：空文本也收口
        存在但无 time.end → 跳过（保留 live——REST 对中途 part 非权威）
        响应中不存在该 part → orphan 标记（仅 idleTerminal 阶段据此丢弃渲染）
    })
    .catch(() => { /* 失败：保留 unsettled；置 dirty → 依赖后续 revision /
                     fallbackTick / session_idle 再触发（rev-1 风险：永久 unfinished）*/ })
    .finally(() => {
      inFlight[mid] = false
      if dirty[mid] && token.hasUnsettledParts() && mid === token.liveMessageID:
        scheduleFullRead(mid)      // trailing 再读
    })

onSessionIdle（扩展）: 既有 refreshImmediate 落地 → onAuthorityCandidate →
  scheduleFullRead 完成 + settle/orphan 处置后 → idleTerminalChecked = true
  （handover 逃生门：此时即使有 unsettled（/full 无 time.end 的真未完成 part），
   交接按 /full 结果处置——有 time.end 已收口；orphan 丢弃；真未完成保留文本至
   交接、由列表 skeleton 落地接管）

sid 切换 / scope dispose：清 inFlight/dirty 表；在途响应按捕验丢弃。
```

**契约红线**（实现注释钉死）：
- `time.end` 判据 = `part.time?.end != null`（**nullish 判定，非 truthy**——空字符串终态文本也收口，权威性来自 `time.end`，rev-1 重要项 3）；
- skeleton 列表结构性不含 part `time`——**缺席不得推断未完成**；携带判据的唯一对账面 = `/full/{mid}`；
- `message.updated` 不是独立终态判据（仅 revision 触发源——现有 `onDigest` 已满足）；
- REST 对 live part 非权威——`/full` 无 `time.end` 的 part 禁止覆盖。

#### 3.5.4 测试（新增写域：`handover.test.ts`、`ChatView.test.ts`）

- part.updated revision 前进 → since 差分返回 mid → /full 同 part `time.end != null` → live 文本被 REST 覆盖 + settled + 后续该 part delta 丢弃；
- /full 同 part `time.end` 为 `null`/缺席 → live 保留不覆盖；
- **空字符串终态**：`time.end != null` 且 text `''` → 收口 + 清空该 part 文本（nullish 判定钉死）；
- **全量路径触发**：`NO_TOKEN` 状态下 revision 触发全量 refresh → candidate 仍发出 → /full 检查执行；
- **session_idle 终稿**：idle → refreshImmediate → /full → settled → handover；/full 中不存在的 part → orphan 丢弃；无 `time.end` → 逃生门交接；
- **dirty/trailing 竞态**：首次 /full 在途时终态 revision 到达（candidate 再触发）→ 结算后再读一次 → 第二次 `time.end` 收口；
- **/full 失败**：网络错误 → unsettled 保留 → 后续 revision/60s fallbackTick 再触发 → 收口（非永久 unfinished）；
- **代次 fencing**：/full 在途时切 sid / 新消息 adopt（代次翻）→ stale 响应丢弃，不污染新会话/新消息；
- **directory fail-closed**：directory 空 → 不发起 /full，settled 状态保留；
- **handover 门**：liveDone 但 unsettled 非空且未 terminalChecked → 不交接；全部 settled → 交接；terminalChecked → 交接；
- 多 part 消息：单 part 收口不影响其余 part 继续累积；
- G1 联动：`token_memory_limit`（门控 true）后被逐 part 增量静默停止 → part.updated revision → /full 收口。

### 3.6 G5 — `partEventRevision` strict `>` 去重（rev-2 修正）

- 键域 = `(mid, pid)`（rev-1 重要项 4：契约权威域 `(sid,mid,pid)`——sid 由流端点天然绑定，per-instance Map 以 `(mid,pid)` 复合键实现）。
- **仅 delta 分支消费**（`message.removed` 帧无该字段——frames.py 实证）。
- payload `partEventRevision` 为 number 且 `<=` 该 `(mid,pid)` 已见值 → 丢弃；`>` → 应用 + 更新；字段缺席/非 number → 跳过去重照常应用（fail-open）。
- 生命周期回收：`resetForNewMessage`/`clearLive` 清账本；mid 切换 adopt 时随 reset 全清（防泄漏 + 防旧消息 revision 污染新消息同 pid）。
- 测试：同 `(mid,pid)` 重复 revision 丢弃；strict `>` 前进接受；字段缺席 fail-open；不同 part 同 revision 值各自接受；mid 切换后同 pid 从零接受（账本已清）。

### 3.7 G2 — 合同测试（可选，不实施实现）

`useTokenStream.test.ts` 补一组用例：delta / removed / `resync{token_memory_limit}` 三帧的重复 `(epoch,seq)` ID 被 `admit` 拦截（固定 id 去重对 sequenced 三帧集合的等价覆盖）。实现零改动。

---

## 4. 批次计划（fixer-glm 实施，**全串行**——rev-1：同工作区并发 build 竞争 `dist/` 与 Git index，禁并行）

| 批 | 内容 | 写域 | 依赖 |
|---|---|---|---|
| **B1** | G7 权限决议帧名 + 反向测试 | `usePendingCards.ts` + `usePendingCards.test.ts`（MainShell 仅核对） | 无 |
| **B2** | G3/G3a snapshot 移除 + 首 delta 状态机 + G6 meta 诊断/门控 + G1 协议 v2（含降级分支）+ ChatView `onMemoryLimit` 消费侧 + memory-limit barrier 类型清理 | `useTokenStream.ts` + `useTokenStream.test.ts` + `ChatView.vue`（回调区） | B1 |
| **B3** | G4 五步算法（settlePart / candidate 全覆盖 / /full 协同 / handover 门 / fencing / dirty-trailing） | `useTokenStream.ts` + `useMessages.ts` + `ChatView.vue` + `handover.ts` + `useTokenStream.test.ts` + `useMessages.test.ts` + `ChatView.test.ts` + `handover.test.ts` | B2 |
| **B4** | G5 partEventRevision 去重 + G2 合同测试 | `useTokenStream.ts` + `useTokenStream.test.ts` | B3 |

- 每批完成即 `pnpm test && pnpm build` 全绿后 commit，再进下一批（build 即部署——AGENTS.md 约定）。
- B4 不含 `replay.ts`（rev-1：若确需扩展公开接口须含对应测试——本方案不需要）。

## 5. 验收标准

1. 每批 `pnpm test` 全量绿 + `pnpm build` 通过。
2. 契约符合性（逐条，含 rev-1 纠正项）：
   - §7.7 协议 v2（门控 true）：零专用动作、流不终止、状态不清；
   - §7.7 终态 REST 合并：`time.end != null`（nullish）才收口；skeleton 缺席不推断未完成；REST 对中途 part 非权威；
   - `partEventRevision` strict `>` + `(mid,pid)` 键域 + 仅 delta + 账本回收；
   - 首 delta 状态机：adopt/reset/防旧帧回归；
   - 4.5.0 F-001：`permission.replied` 乐观关闭 + 幽灵名反向忽略；
   - handover 门：unsettled 参与交接判定 + idle 逃生门。
3. 死代码净移除：snapshot case、truncated 状态、幽灵帧名、memory-limit barrier 类型（grep 无残留）。

## 6. 风险与缓解（rev-2 增补）

- **首 delta adopt 误判**（旧帧夺权）：SSE 保序 + `admit` seq 去重双保险；测试钉死 replay 帧不回退 mid。
- **/full 晚到写错会话/代次**：捕验 (sid, directory, gen) 全复核 + sid 切换清在途表。
- **空文本终态无法收口**：nullish 判定钉死。
- **/full 失败永久 unfinished**：dirty 标记 + revision/fallbackTick/idle 再触发。
- **handover 死锁**（unsettled 永存）：idleTerminalChecked 逃生门。
- **运行版本不确定**（rev-1 不确定项）：`tokenFrameSeq` 连接级门控消解——不依赖部署假设，旧栈自动走降级分支。
- 回滚：每批独立 commit，按批 revert。

## 7. rev-1 评审意见落实对照

| rev-1 意见 | 落实 |
|---|---|
| 阻塞 1（首 delta 建立） | §3.2 G3a 状态机 + 安全性论证 + 测试 |
| 阻塞 2（candidate 覆盖面） | §3.5.2 全路径挂点（含全量/idle/恢复） |
| 阻塞 3（handover 冲突） | §3.5.1 handover 门 + 逃生门 + handover.ts 入写域 |
| 阻塞 4（在途丢 trailing） | §3.5.3 dirty/trailing 再读 |
| 重要 1（directory） | §3.5.3 fail-closed |
| 重要 2（代次 fencing） | §3.5.3 捕验 + 在途表清理 |
| 重要 3（nullish 判定） | §3.5.3 红线 + 空文本测试 |
| 重要 4（G5 键域/帧范围） | §3.6 `(mid,pid)` + 仅 delta |
| 重要 5（G6 重复实现） | §3.3 缩减为诊断 + 门控，不动 replay.ts |
| 重要 6（运行版本证据） | §3.4 能力门控替代部署假设 |
| 建议（反向测试/合同测试/barrier 清理） | §3.1 / §3.7 / §3.4 |
| 批次（禁并行/写域） | §4 全串行 + B3 写域扩充 |
