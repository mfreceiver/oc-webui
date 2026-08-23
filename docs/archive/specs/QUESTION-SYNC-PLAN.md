# Question-Sync 方案（question 挂起期消息不可见根修）

> **[ARCHIVED @ 2026-08-23]** Q1-Q4 全部 22 项验收已实现，7 个测试 describe 块存在。原路径 docs/specs/QUESTION-SYNC-PLAN.md。
> 状态：v2（oracle 审定 REVISE 后修订，已实施 @2026-08-23（Q1-Q4 全量落地，二轮代码核验通过））
> 基线：omos/question-sync @ d523fc5（main）
> 证据来源：六车道调研（webui×3 explorer + oc-slimapi sidecar + opencode 上游 + ocdroid 对照）+ fixer-sgpt 两轮复核 + oracle 终审（REVISE→已按 R1-R9 修订）

## 0. 背景与根因摘要

**Bug 现象**：assistant 消息后紧跟 question，用户回答/拒绝前看不到那条消息。

**已确认根因（双故障条件）**：

1. **权威同步缺口（结构性）**：`question.asked` 是「text/question parts 均已落库」的可靠因果屏障（上游 persistence-before-asked，exp-10 确证），但前端只把它交给 `usePendingCards` 画卡片（`MainShell.vue:671-679`），不驱动消息同步。消息骨架创建产生 message digest（可能只含空/不完整 parts），之后 part 级更新**不推进 messagesRevision、不产生 digest**（sidecar `global_hub.py:76-83,885-908`）。挂起期间无新事件 → 5s trailing 根本不启动（它是触发后节流，非轮询）→ 权威列表停在旧状态直到回答后流继续才出现新 digest。
2. **live overlay 缺失（现场因子，待日志闭合）**：健康 token 流下 live 文本应可见。候选来源：continuity resync `clearLive()`（`useTokenStream.ts:299-317`）、`token_memory_limit` 清 live 但不上抛恢复（`:285-297`）、token 流未建立（此因子**不由 Q2 覆盖**——无 liveText 可 freeze，由 Q1 barrier 读独立兜底）。

**已排除**：QuestionCard 遮挡、客户端扣留 part、刷新冻结、sidecar idle→terminate 链（上游 question 挂起保持 busy）、SSE 断线丢 digest（replay/resync 契约覆盖）、刷新页面（loadInitial 立即恢复）。

**设计约束（不可违反）**：
- C1：**不得放宽 liveHandover 为 `liveInList`**——早期 digest 可能只读到骨架（空 parts），放宽会稳定丢文本。现有严格门槛（liveInList && liveDone && post-idle fresh evidence）保持。
- C2：所有恢复路径必须走 useMessages 既有状态机（SyncState/bumpSeq/deltaEpoch/refreshSeq 代次语义），不得旁路刷新。
- C3：resync 优先级 > question barrier 同步；Retry-After/auxiliary backoff 照常遵守（一切新增路径必须有 inAuxBackoff 落点）。
- C4：模块化、语义干净、无兼容包袱。

**oracle 已裁事项（不再开放）**：
- (a) **双行可接受，不引入 question-paused 交接**。理由：①question-paused 变体把 handover 唯一证据门变多模态门，测试矩阵翻倍，收益仅 cosmetic；②双行内容相同（live 文本在 question 前已流完，barrier 读到同一份），非信息冲突，窗口自闭合；③日后若需优化是纯 ChatView 呈现层改动，与状态机正交。
- (b) **token_memory_limit 恢复信号 = 新增 `opts.onMemoryLimit?.()` 独立回调**，不复用 onResync。理由：语义不同类——onResync 是权威通道连续性断裂（触发 resyncRecovery 冷启动：drain/expanded 重验证/恢复横幅），memory_limit 是 token 域事件，控制面 replay 已覆盖权威侧，只需 freeze live + 一次权威读重新锚定；灌进 onResync 会过重且扩大 C3 交互面。

## 1. 批次划分

| 批次 | 内容 | 优先级 | 写域 |
|---|---|---|---|
| Q1 | question.asked → 即时权威同步 barrier | P0 | MainShell.vue, ChatView.vue, useMessages.ts |
| Q2 | resync/memory-limit 冻结 live + 权威恢复通知 | P1 | useTokenStream.ts, ChatView.vue, useMessages.ts |
| Q3 | 可见会话 continuity resync 即时恢复 | P2 | useMessages.ts |
| Q4 | 控制面真实重连后节流对账 | P3 | MainShell.vue, useMessages.ts |

依赖：Q1 独立；Q2 依赖 Q1 的恢复入口；Q3 独立；**Q4 依赖 Q1**（复用 barrier 入口 kind:'reconnect'）。顺序 Q1→Q2→Q3→Q4，每批 rev-sgpt 门控。

## 2. 批次 Q1（P0）：question barrier 同步

### 问题
question.asked 到达时权威列表可能是旧快照，且之后不再有任何事件驱动同步；60s fallbackTick 的 SYNCED 态走 fetchDelta，而 part 更新不推进 since token → delta 空转，parts 永停留旧状。

### 设计

**入口（MainShell.vue:671-683 'message' 帧分支）**：收到 `question.asked` 帧后，除 `cards.onEvent(qp)` 外，显式判定 `qp.properties.sessionID === selected.id && qp.directory === selected.directory`（对齐 digest 判据 L630-633），命中才调用消息层 barrier 入口 `syncAfterBarrier(kind: 'question', hintMessageID?)`。他会话 asked 不触发。hidden 页签收到 asked 仍发读（SSE 驱动非轮询，无流量顾虑），仅退避尊重 P6。

**useMessages `syncAfterBarrier(kind, hintMessageID?)`**：
- **代次所有权（R1，替代 barrierGen）**：不引入新计数器。barrier 读执行路径与 `refreshImmediate()` 同构：自身 `bumpSeq()`（:310-328，含 deltaEpoch+1 / deltaInFlight 释放）→ 全量首页读 → `mergeFirstPage` → `adoptTokenFromFullPage`。bumpSeq 自动作废一切 barrier 前在途请求（(gen,seq) 双闸丢弃既有模式），「旧响应不构成覆盖」天然成立。
- **全量非 delta**：必须全量首页读——part 更新不推进 since token，delta 空转。
- **pendingResync 挂起与补发（R1）**：`pendingResync` 存在时记 `pendingBarrier = {kind, hintMessageID}` 挂起；补发点写死为 `consumePending('resync', seq)`（:1173-1190）内追加 pendingBarrier 判定，**成功失败同规**（resync 失败进 recoveryError 时 barrier 读仍补发——与 :946-947「失败恢复没满足任何事件」注释一致，否则原 bug 场景下消息继续不可见 = 饿死路径）。
- **去重（R3）**：Map key `(sessionID, questionID)`，in-flight 单次。**生命周期**：`resetForNewSession` 清空 + `onScopeDispose` 清空 + question 终态帧（replied/rejected，与 usePendingCards 移除卡片同源事件）逐键删除。不设 cap（单会话单 pending question 是现实上界）。kind 维度与 Q4 重连对账分开（reconnect 用独立 30s 时间戳，不进此 Map）。
- **重试与兜底（R2/R4）**：hintMessageID 来源 = ChatView 的 `token.liveMessageID`（question 打断的正是该 generation；QpControlFrame properties 无 messageID）。fresh page 含 hint ID → 正常入列；不含 → 退避重试 2 次（500ms/2s，尊重 inAuxBackoff）；重试耗尽 → 置 `barrierPending = true`，**仅 post-barrier 全量读成功才清除**；`fallbackTick`（:392-399）起首检查 `barrierPending → void refresh()`（全量），优先于差分分支——**delta 不构成兜底**。无 hint（无 live，如跨端提问）→ 跳过 contains 校验、单次读取不重试（无完整性判据）。

**已接受的交互行为（实现者不得「修复」）**：
- barrier 读 bumpSeq 作废在途 loadMore（响应按代次丢弃，nextCursor 不动）→ 用户需重新翻页，语义安全。
- barrier × DELTA_IN_FLIGHT：bumpSeq 内 deltaEpoch+1/deltaInFlight 释放（:323-326）已覆盖，权威页 adoptTokenFromFullPage 恢复 SYNCED——机制已有，仅需测试锁定。
- 双行显示：question 挂起期间权威行 + live 行并存可接受（oracle 裁定 a），不引入 question-paused 交接。

### 测试（R9 补充）
- question.asked（当前会话，sessionID+directory 双判）→ 全量 GET 发出（非 delta）且 barrier 前在途响应不覆盖
- 他会话 asked → 不触发
- 重复 asked（同 questionID）→ 合并为一次
- fresh 不含 hint ID → 重试 2 次后置 barrierPending
- fallbackTick 遇 barrierPending 发全量 refresh 非 fetchDelta；barrier 读成功后清除恢复差分
- pendingResync 存在 → barrier 挂起；**resync 失败（recoveryError）→ barrier 仍补发**（经 consumePending）
- barrier × DELTA_IN_FLIGHT：在途差分作废 + token 经 adoptTokenFromFullPage 重落 SYNCED
- barrier × 在途 loadMore：响应按代次丢弃，nextCursor 不动，可重翻
- 无 liveMessageID → 单读不重试
- auxiliary backoff 窗口内 → 延迟到窗口结束
- 终态帧 replied/rejected → Map 逐键删除；切会话 → Map 清空

## 3. 批次 Q2（P1）：live 冻结与恢复通知

### 问题
- continuity resync `clearLive()` 与权威恢复之间有黑屏窗（恢复走 5s trailing）
- `token_memory_limit` 清 live 却不上抛，完全依赖 token snapshot 重建——若服务端已弃 LivePart 则永久黑屏

### 设计

**useTokenStream 冻结语义**：`clearLive()` 前保留 presentation 快照：
- 新增 `frozenLive = ref<{messageID: string, text: string} | null>(null)`（**ref 暴露**，渲染侧持续消费而非一次性事件；不放回调参数）。
- continuity resync → `opts.onResync?.()` 前 freeze。
- `token_memory_limit` → freeze + **新增 `opts.onMemoryLimit?.()` 独立回调**（裁定 b：不复用 onResync——语义不同类，避免误触发 resyncRecovery 冷启动）。
- 清除时机：权威 fresh read 确认同 messageID / **token 流重建后收到不同 messageID 的 snapshot**（generation 已翻页，旧 frozen 必是陈旧稿）/ 新 snapshot 重建 live / 会话切换 / 组件销毁 / message.removed 确认。
- **frozen 建立即触发消息层恢复**（接 Q1 同款权威读入口，kind: 'memory-limit' / resync 恢复路径），不等 trailing。

**ChatView 渲染**：live 空但 frozenLive 存在且权威未含该 ID → 渲染 frozen 文本（弱提示「正在恢复流…」可选）。frozen 跨 session/message generation 不可复用（校验 messageID）。服务端弃 LivePart 且权威读不含该 ID → frozen 常驻（可接受）+ **console.warn 一次**（现场因子观测性，不阻断）。

**范围声明**：Q2 不覆盖「token 流未建立」候选根因——无 liveText 可 freeze，该场景由 Q1 barrier 读独立兜底。

**frozenLive × loadMore**：liveInList 式成员判定只覆盖已加载窗口，深页消息 frozen 不误清（可接受，声明即可）。

### 测试
- resync → frozen 保留显示 → 权威确认后清除
- memory_limit → frozen + onMemoryLimit 发出
- token 流重建收到**异 messageID snapshot** → frozen 清除
- 会话切换 → frozen 清除
- 权威永不确认 → frozen 持续 + console.warn 一次

## 4. 批次 Q3（P2）：resync 即时恢复

### 设计
`onResync()`（useMessages:1211-1217 现走 `scheduleRefresh('resync')`）对当前可见会话改为：**前置条件 `!inAuxBackoff()` 时零延迟** coalesce 一次 `resyncRecovery()`；`inAuxBackoff()` 为真时降级回 `scheduleRefresh('resync')`（退避感知路径照旧，C3 落点）。合并形态 = **queueMicrotask 级合并**（同批帧合一）；跨批的在途接管重复请求是已接受代价（bumpSeq 接管 :872-875 既有注释），**不新造队列**。revision watermark 清除、旧 delta token 作废、bumpSeq 代次语义保持。

### 测试
- resync → 立即请求（不等 5s）
- inAuxBackoff 窗口内 resync → 降级 scheduleRefresh('resync')（退避感知）
- 同批多 resync → queueMicrotask 合并为一次
- resync 优先级仍高于 digest/question barrier

## 5. 批次 Q4（P3）：控制面重连对账

### 设计
**插入点写死（B12）**：useControlSse 的 epoch 由 replay 层单一所有权解析、MainShell 只消费 `sse.value.epoch`（:574）。「同 epoch 重连」分支 = `decideEpochRecovery` 中 `epoch === lastSeenEpoch && !hadResyncFrame` 的现成空操作分支（MainShell.vue:583 附近）——在此插入对账调用。`epoch === null`（meta 缺失）路径已由既有全量恢复链覆盖，Q4 不处理。

对账 = 复用 Q1 barrier 入口（kind: 'reconnect'），当前可见会话，节流 ≥30s（**独立时间戳去重 key，与 Q1 (sid,qid) Map 分维**，避免 reconnect 对账与 question barrier 互相吞掉）。

### 测试
- 断开→重连（同 epoch）→ 对账一次
- 30s 内多次重连 → 合并
- 初次连接 → 不额外对账（loadInitial 已覆盖）
- epoch 变化 → 既有 epoch 恢复链接管，Q4 不触发

## 6. 验收与发版

- 每批次：pnpm test 全绿 + pnpm build 成功 + rev-sgpt 门控 ≥9 PASS
- 全部完成后：worktree 全量终验 → 合并 main（若有他人提交先 rebase 整合）→ patch 版本 v4.14.1 → tag + push

## 7. slimapi 组需求（另行整理为提示词，本仓不实施）

1. part 变更进入 revision/delta 语义（根治）
2. question.asked 时提供可获取最新 parts 的明确 authority barrier
3. token_memory_limit 语义明确「必须转向权威同步」
4. 诊断字段：epoch/seq/replay reason/messageID/content revision
