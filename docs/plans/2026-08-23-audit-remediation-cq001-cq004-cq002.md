# 审计修复方案 — CQ-001 / CQ-004 / CQ-002

**输入**：`docs/automatic/20260823-1305_deep-code-quality.md`（审计终稿）+ rev-sgpt 终审 PASS 附强制约束（2026-08-23）
**审阅**：rev-sgpt 方案审阅 **APPROVED_WITH_CONDITIONS**（rev-2，8 项门控附加条件已并入下文，fixer 以本文档为单一事实源）
**执行**：fixer-glm（单实例顺序批次；并发 build 禁忌 → 不并行 verify）
**验证门槛**：每批次 `pnpm test` 全绿 + `pnpm build` 成功（AGENTS.md：build 完成即部署）

---

## rev-sgpt 门控约束全集（终审 4 条 + 方案审阅 8 条，fixer 必须逐条遵守）

1. **禁止「异 mid delta 无条件换代」**——首 delta 认领只允许在 `liveMessageID === null` 时发生；非空且异 mid 的 delta 必须拒绝。mid 切换只能经 `clearLive()` 换代边界后由 null 态重新认领。**不得在 session_idle / adoptFinalParts 分支提前清 live**（它们本身不把 mid 置 null）。
2. **合法 v4 测试改写是强制项**——所有声称验证 v4 行为的测试必须移除「v4 实例 + snapshot 前导帧」的非法初始化；snapshot 分支仅保留 2-3 个明确标注的 legacy 防御用例，不得再被任何 v4 行为测试用作初始化前提。
3. **必备测试用例**：首 delta 认领 / 同 mid 续写 / 重复 seq 抑制 / live 非空时异 mid 不误换代（含**更高 seq** 的异 mid 仍拒绝）/ 终态清理后下一 mid 可认领 + 附加回归场景（见 1C）。
4. **CQ-004 同文件顺带实现但为独立小 helper，不得借此重构 token 状态机**——先查 partEventRevision，再进行任何文本或 ownership 写入；覆盖全部清理生命周期；字段无效 fail-open。
5. 保留 `mid === null` 校验；**删除 `onFirstClaim?.()` 之类占位**——首认领附属动作必须写死（见 1A）。
6. revision 账本用**无碰撞键**（嵌套 `Map<mid, Map<pid, number>>`）+ 严格数值校验；无效值 fail-open 且不写账本；**异 mid 被拒帧不得推进账本**；`adoptFinalParts()` **逐 part 清理，禁止整表 clear**；普通网络重连 / visibility pause-resume / `token_memory_limit` **不清账本**。
7. v4 测试采用**事件专用合法 wire helper**（见 1C 拆分清单）。
8. **删除 OBS-2 顺手修改**（范围纪律，fixer 不得自选扩展）；回滚必须覆盖新增文件与 dist 重建（见回滚节）。

## Batch 1 — CQ-001 + CQ-004（同文件热修）

**文件**：`src/composables/useTokenStream.ts` + `src/composables/useTokenStream.test.ts`

### 1A. delta 分支三态认领（CQ-001 本体）

现状（审计锚点）：delta case `:381-403`，`:385` `mid !== liveMessageID.value → return`（唯一 live 认领点在 snapshot 分支 `:338-344`，而 v4 wire 结构性不发布 snapshot 族）。`resetForNewMessage()`（`:287-294`）清 liveParts/truncated/双 ownership/done，**但不直接清 `liveText`**（派生缓存）——首认领须显式同步。

改法（三态；附属动作写死，无占位回调）：

```
delta case 入口（在 :385 附近改写）：
  if (mid === null) return;                      // 保留 null 校验（约束 5）
  if (liveMessageID.value === null) {
    resetForNewMessage();                        // 清 message-local 状态（liveParts/双 ownership/truncated/done）
    liveMessageID.value = mid;                   // 首认领（仅空态）
    frozenLive.value = null;                     // 对齐 snapshot 认领路径 :343 的附属清理
    liveText 同步为 ''（与已清空的 liveParts 保持一致——按 liveText 的派生/缓存实现选择重算或显式清空）
  } else if (mid !== liveMessageID.value) {
    return;                                      // 异 mid 拒绝：迟到旧消息帧，禁止换代（约束 1）
  }
  // 之后按现有顺序继续：truncated 丢弃 → restOwned 丢弃 → revision 门（1B）→ streamOwned 登记 → 文本追加
```

- snapshot 分支（`:331-380`）**本批次保留**（防御性死代码，头部加注释：「v3-only legacy：v4 wire 结构性不发布 snapshot 族（fanout _deliver_v3_only）；保留为防御路径，后续 cleanup 批次可删」）。其对应测试改标注 `describe('legacy v3 snapshot path (defensive, not on v4 wire)')`，仅保留 2-3 个代表用例。
- 其余分支（resync 分档、session_idle、memory-limit advisory）零改动；**不得**在 session_idle / adoptFinalParts 中提前清 live（换代边界只有 `clearLive()`）。

### 1B. partEventRevision strict `>` 去重（CQ-004，独立小 helper）

- 账本：嵌套 `Map<mid, Map<pid, number>>`（无碰撞键，约束 6），封装为独立 helper（如 `createPartRevisionLedger()`：`check(mid, pid, rev): boolean` + `forgetPart(mid, pid)` + `forgetMessage(mid)` + `clear()`）。
- 数值校验：仅 `typeof value === 'number' && Number.isSafeInteger(value) && value >= 0` 参与；缺失/字符串/非有限数 → fail-open 放行且**不写账本**。
- 帧处理顺序（约束 4/6，写死）：
  1. 校验 sid/mid/pid；
  2. 三态 mid 门（异 mid 拒绝**不得推进账本**）；
  3. truncated / restOwned 等只读短路；
  4. revision strict `>` 原子检查并更新（`rev <= last` → 丢弃）；
  5. 最后才写 streamOwned / liveParts / liveText。
- 生命周期清理（精确清单）：`resetForNewMessage()`（forgetMessage）、`clearLive()`（clear）、`adoptFinalParts()` **逐 part forgetPart——禁止整表 clear**（多 part 部分收口不得丢其他 unfinished part 的 watermark）；`close()` / `onSessionChange()` / continuity resync 经 `clearLive()` 覆盖。**普通网络重连、visibility pause/resume、`token_memory_limit` 不清账本**。
- 与 replayDedup（`:327`，(epoch,seq) 域）正交：后者先执行，本 helper 为第二层 (mid,pid) 域防线。snapshot 分支同样过 revision 门（保持两层防线一致）。

### 1C. 测试改写（强制项）

- **事件专用合法 wire helper 拆分**（约束 7，不笼统改造现有 `frame()`）：
  - `metaFrame()`：无 ID；
  - `v4DeltaFrame()`：SSE `id:` 行与 payload `seq` 同值（形如 `t:<sid>:<epoch>:<seq>`）；
  - v4 `message.removed`、memory-limit resync：带 ID/seq；
  - continuity / session_idle resync：不带业务 seq；
  - `legacySnapshotFrame()`：只用于明确标注的历史防御测试。
  - 构造参照复现文件 `docs/automatic/.work/20260823-1305_deep-code-quality/reproductions/cq6_v4_live_init.test.ts.bak`。**复现用例优先并入现有测试文件**（`useTokenStream.test.ts` 新 describe 块），避免新增未跟踪文件（回滚约束 8）；确需新文件则在方案回滚清单记录。
- 必备用例（约束 3 全集 + 方案审阅附加回归）：
  1. 首 delta 认领：meta + 带 id delta → liveMessageID 建立、active true、liveText 追加
  2. 同 mid 连续 delta 续写（三帧拼接）
  3. 重复 (epoch,seq) 重放抑制（replayDedup 层，已有用例保持）
  4. **异 mid 拒绝**：live=m1 时 m2 delta 到达 → 不换代、liveText 不变、active 保持
  5. **更高 seq 的异 mid 仍拒绝**（seq 保序不构成换代依据）
  6. **终态后下一 mid 可认领**：m1 流 → session_idle → clearLive → m2 首 delta → 认领成功
  7. partEventRevision：缺席 fail-open / 相同 part 全新 seq 但相等或回退 revision → 丢弃 / 跳跃接受 / **不同 part 的 revision 相互独立**
  8. **被拒异 mid 帧不污染 revision 账本**（clearLive 后该 mid 可正常认领，不被旧值抑制）
  9. **部分 adoptFinalParts 后未收口 part 的 watermark 保留**
  10. session change / continuity resync 清理账本；**普通重连 / visibility / memory-limit 不清账本**
  11. 既有矩阵回归：F-020 memory-limit 分档、Q2 冻结、代次 fencing、重放去重——全部改用合法 v4 初始化后必须仍然全绿
- 删除/改写所有「v4 实例 + snapshot 前导」用例（审计指认 `:563-579`、`:998` 等遍布全文件）；snapshot 路径仅留 2-3 个 `legacy v3 snapshot path (defensive, not on v4 wire)` 标注用例。

### 1D. 验收

- `pnpm vitest run src/composables/useTokenStream.test.ts`（+新文件）全绿；`pnpm test` 全量 2288+ 全绿；`pnpm build` 成功。
- 行为验收：合法 v4 流建立 live（复现用例 1 转正后通过）。

## Batch 2 — CQ-002（独立文件，小改）

**文件**：`src/composables/usePendingCards.ts` + `src/composables/usePendingCards.test.ts`

- `:51-55` `RESOLVE_TYPES` 改为 `['permission.replied', 'question.replied', 'question.rejected']`（真实帧名，sidecar hub_types.py:132-147；v2 经既有 normalize 剥 `.v2` 段自动命中，无需额外条目）。
- `ASKED_TYPES`（`{question.asked, permission.asked}`）核对无误，零改动。
- 测试：既有 6+ 幽灵名用例（`:392-435` 等）全部改真实帧名；新增反向用例——`.resolved` 幽灵名必须**不**移除卡片**且不触发 `getPermissions`**（双重断言，防回归钉）；新增 `permission.v2.replied` 命中用例；保留/强化「外部决议 → 卡片移除 + scheduleRefresh 触发 getPermissions」断言（复现文件 `g7_permission_ghost.test.ts.bak` 三用例可直接转正，同样优先并入现有测试文件）。
- 验收：`pnpm test` 全绿 + `pnpm build` 成功。

## 明确不做（本轮范围外，防热修扩散）

- **CQ-003（P3 handover unfinished 判据）**：涉及 β 五步算法与 session_idle 兜底的交互设计（加严可能重新引入 live 滞留），需独立方案+门控，单独批次处理。本轮仅在审计报告中保留记录。
- **OBS-1（useMessages 拆分）/ OBS-2（能力键注释）/ OBS-3（CI）**：工程改进项，另行排期。**OBS-2 注释修正已按方案审阅意见从本轮删除——fixer 不得自选任何范围外扩展**（约束 8）。
- 不 commit、不 push（用户未要求）；修复完成后由编排者汇报，工作区留改动 + dist 已更新。

## 执行序列

```
fixer-glm（单会话，attempt_id 逐批记录）
  Batch 1 → pnpm test && pnpm build → 绿 → Batch 2 → pnpm test && pnpm build → 绿 → 报告
失败处理：同批次修复失败 ≤2 次；第 3 次失败升级回编排者（按 fixer 派发纪律）
完成后：rev-sgpt 最终门控（验证修复实现 vs 本方案 + 12 条门控约束全集）
```

## 风险与回滚

- 风险集中点：1A 三态认领与既有代次 fencing/冻结逻辑的交互（fixture：F-020 分档、Q2 冻结用例守门）；1B 账本清理遗漏导致误抑制（用例 7-10 守门）。
- 回滚（**fixer 开工前在报告中先记录基线 `git status --short`；回滚仅撤销 fixer 自身变更**）：
  1. 已跟踪文件（useTokenStream.ts / useTokenStream.test.ts / usePendingCards.ts / usePendingCards.test.ts）：`git checkout -- <files>` 恢复；
  2. **若 fixer 新增了测试文件**（如复现转正为独立文件）：`git checkout --` 不会删除未跟踪文件，必须 `rm` 显式删除并在回滚记录中列明；
  3. 回滚后执行 `pnpm build` 重建 dist（部署双入口直接消费 dist，必须同步重建以恢复线上行为）。
