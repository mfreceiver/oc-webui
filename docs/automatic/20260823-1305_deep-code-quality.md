# Automatic Deep Code Quality Audit — 20260823-1305

> **修复记录（2026-08-23 同日完成）**：CQ-001/CQ-004/CQ-002 已按方案 `docs/plans/2026-08-23-audit-remediation-cq001-cq004-cq002.md`（rev-2）修复并通过 rev-sgpt 门控（初审 FAIL 3 项 → 返工 → 复审 GATE PASS）。4 文件 +708/-293（useTokenStream.ts/+100、useTokenStream.test.ts/+854、usePendingCards.ts/+8、usePendingCards.test.ts/+39），2305/2305 tests 全绿，build 已部署。CQ-003 与 OBS 项留待后续排期。

> 审计对象：oc-webui @ 9343c76（v4.15.3，main）
> 焦点：oc-slimapi 4.12.0 修订六对接（cf37d64..9343c76）+ 全仓正确性深审
> 方法：4-agent 波次（架构/正确性/测试 → 对抗反证）+ 主 agent 第一手复核 + 可执行复现
> 契约权威：oc-slimapi/docs/specs/v4-contract.md 修订六 + CLIENT_CHANGES.md

---

## 1. Executive Summary

**审计结论**：α（token_memory_limit advisory 协议 v2）与 β（终态收口五步）两个新合入特性**实现质量高**（增量测试全 A 级、契约覆盖 ~95%、门控三轮修复沉淀扎实），未发现 α/β 新逻辑中的正确性缺陷。但深审发现 **2 个 P1 级 VERIFIED 缺陷**——均为「客户端 v3 时代残留 × sidecar v4 wire 语义收紧」的跨仓交互断链，其中 **CQ-001（v4 live 流式初始化断链）自 sidecar ≥4.11.0 部署起静默杀死了全部 token 流式动画**（消息文本降级为 part 边界批量出现），且被同源误解的测试掩盖（客户端测试注入了 v4 wire 上结构性不存在的 snapshot 帧）。

| 级别 | 数量 |
|---|---|
| P0 | 0 |
| P1 | 2（CQ-001、CQ-002） |
| P2 | 0 |
| P3 | 2（CQ-003、CQ-004） |
| Observation | 3（OBS-1/2/3） |

**最值得立即处理**：CQ-001（恢复流式动画）与 CQ-002（外部权限决议卡滞留）——两者修复面都很小（各 ~10 行 + 测试改写）。

**总体工程健康度**：中上。同步子系统（useMessages/useTokenStream/ChatView）复杂度极高（1933/659/1903 行，08 月以来 32/22/36 commits）但防护文化好（代次 fencing、identity token、fail-closed 惯例一致）。**结构性风险**：无 CI + 跨仓契约一致性靠人工同步（CQ-001 正是这类失败的产物）。

## 2. Repository & Git Baseline

- branch：`main`；HEAD：`9343c76ddfa8e00cdf5c1c6843e2da8119fd90ac`（tag v4.15.3）
- 初始工作区：仅未跟踪 `docs/plans/`（审计前会话的方案文档，非 HEAD 内容，未触碰）
- remote：origin → git.vectory.cn/mfreceiver/oc-webui.git
- 技术栈：Vue 3 + Vite（rolldown）+ vitest 4 + happy-dom + vue-tsc；纯前端静态部署，双入口消费 dist/
- 审计基线 diff：cf37d64..9343c76（5 commits，11 files，+1340/-229；核心三文件 useTokenStream.ts/useMessages.ts/ChatView.vue）
- sidecar 参照仓：/home/mar/personal_projects/oc-slimapi（4.12.0，修订六）

## 3. Audit Scope

**已覆盖**：
- cf37d64..9343c76 全部变更（α advisory 协议 v2、β 终态收口五步、seq 账本、protocol.ts 窄化函数）
- 三重点文件全量精读 + 交叉仓源码对照（frames.py/fanout.py/budgets.py/hub_types.py/skeleton.py/ingest.py/config.py）
- 控制面链路（digest/messagesRevision/?since/ETag/q-p 直推/权限卡）
- 测试体系真实性（4 个增量测试文件逐块）+ tsconfig/CI 配置
- Git 历史（churn 分析、fix(sync) 修复循环 10 连、β 门控三轮提交溯源）

**未覆盖/浅覆盖**：UI 组件视觉层（AssistantMessageRow 等仅抽查）、FilesTab/DiffTab 等非同步模块、safety of deployment 双入口符号链接（无变更不查）。

## 4. Commands & Tests Executed

| 命令 | 结果 |
|---|---|
| `pnpm test` | 93 files / 2288 tests 全绿（16.96s；ECONNREFUSED:3000 为既有 dev-server 探测噪声） |
| `pnpm build` | vue-tsc -b + vite build 成功（881ms；index chunk 546KB gzip 192KB 警告为既有） |
| `pnpm vitest run src/composables/__audit_repro_cq6.test.ts` | 2/2 通过（CQ-001 复现 + v3 阳性对照） |
| `pnpm vitest run src/composables/__audit_repro_g7.test.ts` | 3/3 通过（CQ-002 复现 ×2 + 幽灵名阳性对照） |
| git log/diff/show/grep（两仓） | churn 统计、R1-R4 rev-gate 提交溯源（2b98f0c 2026-08-18 ⊆ v4.11.0）、wire_v4 路由传递链 |

## 5. Verified Findings

### CQ-001 — v4 live 流式初始化断链：唯一 live 认领点是 v4 结构性不发布的 snapshot 帧

- **Severity**：P1（核心用户体验路径——token 流式动画自 sidecar ≥4.11.0 部署起完全失效）
- **Confidence**：0.97（REPRODUCED + 双仓源码静态证明 + git 时间线）
- **Location**：
  - 客户端唯一认领点：`src/composables/useTokenStream.ts:340`（`liveMessageID.value = mid`，在 `case 'message.part.snapshot'` 内）；delta 分支 `:385` 要求 `mid === liveMessageID.value`（初始 null → 全拒）；全仓 grep 无第二赋值点
  - sidecar v4 三路抑制：`oc-slimapi/.../fanout.py:258-269`（attach 无 prefill）、`:748/:813`（direct emit 双路 `wire_v4 → return`）、`:460-506`（`_fanout_frame` → `_deliver_v3_only`）；路由恒 `wire_v4=True`（routes/token_stream.py:151）
- **Relevant Git Context**：sidecar rev-gate R2「snapshot 族全路径 v4 隔离」commit 2b98f0c（含于 v4.0.0——v4 wire 有史以来即不发 snapshot）；客户端 v4-only 切换 466d45e（2026-08-20）后断链生效——**断链起点 = 客户端切 v4-only 之时（约 3 天）**。
- **Trigger**：任何 v4 合规流：meta 首帧 → `message.part.delta`（带 `id: t:sid:epoch:seq`）。首个 delta 因 `mid !== liveMessageID(null)` 被丢弃，此后所有 delta 同理。
- **Execution Path**：sidecar flush loop 发布 delta → 客户端 replayDedup.admit（通过）→ switch → delta case → `:385` mid 失配 → return。无任何状态建立。
- **Evidence / Reproduction**：`docs/automatic/.work/<RUN_ID>/reproductions/cq6_v4_live_init.test.ts.bak`——真实 v4 wire 形态（meta + 带 id delta ×3）断言 `liveMessageID === null && active === false && liveText === ''`，同时 `lastEventAt !== null && frames.length > 0`（反 tautology：帧确实被解析）；v3 snapshot 阳性对照正常建立 live。
- **Expected Behavior**（契约 CLIENT_CHANGES P4/修订六）：v4 客户端应在首个业务 delta 到达时认领 live 消息（本仓此前 rev-1 方案评审已明确要求「首 delta 状态机」，实施时以保留 snapshot 分支替代，而 v4 wire 不发 snapshot）。
- **Actual Behavior**：live 永不建立 → 无流式动画；消息文本仅在 part 完成态（part.updated → revision → ?since 差分，skeleton 原样内联 TextPart.text，skeleton.py:955-963）以 part 为粒度批量出现；generation 终态经 session_idle → refresh 正常落地。**即「能用但丢了流」**，窗口自客户端 v4-only 切换（466d45e，2026-08-20）起约 3 天。
- **Root Cause**：v3 时代的 snapshot 认领路径成为唯一入口，v4 wire 语义收紧（snapshot 族结构性不发布）后无人补首 delta 认领。
- **测试掩盖机制**：`useTokenStream.test.ts` 大量用例（含 β 新增 :563-579/:998 等）以「v4 实例 + snapshot 前导帧」初始化——该帧组合在 v4 wire 上不合法（Agent 4 实证），实现与测试同源误解互证绿灯。
- **Impact**：全部会话的全部消息流式动画失效；`active` 恒 false（Composer 状态机、live 区块渲染等相关消费面全部静默停摆）。
- **Recommended Fix**：delta 分支增加认领逻辑——`liveMessageID === null || mid !== liveMessageID` 时（配合 replayDedup 的 (epoch,seq) 保序保证）`liveMessageID = mid; resetForNewMessage()` 后应用 delta；snapshot 分支保留为 v3 兼容或直接删除（v4-only 窗建议删）；**必须**同步改写测试为合法 v4 wire 形态。
- **Recommended Regression Test**：复现文件的两用例直接转正（合法 v4 wire 流建立 live + v3 阳性对照）+ 「跨消息 delta 切换认领 + 旧 mid 迟到帧（重放）不回退」用例。
- **Adversarial Review**：Agent 4（rev-sgpt）独立从 sidecar 侧证明三路抑制并给出 P1 定性；主 agent 补齐客户端唯一赋值点 grep、路由 wire_v4 传递链、git 时间线与可执行复现。

### CQ-002 — permission 决议幽灵帧名：RESOLVE_TYPES 匹配从未上 wire 的 `.resolved`，外部决议卡滞留

- **Severity**：P1（高价值路径：跨终端/外部权限决议后本端卡片无界滞留，纯 permission 场景无自愈通道）
- **Confidence**：0.95（REPRODUCED + sidecar 源码帧名集合证明）
- **Location**：`src/composables/usePendingCards.ts:51-55`（`RESOLVE_TYPES` 含 `permission.resolved`）；消费点 `:397-424`
- **Relevant Git Context**：sidecar 4.5.0 F-001 拼写纠正——真实帧名 `permission.replied`/`permission.v2.replied`（`oc-slimapi/.../hub_types.py:132-147` IMMEDIATE 集合 + INTERFACE_MAP.md:85 + global_hub.py 无 `.resolved` publisher）；客户端漏改。question.* 侧帧名（`question.replied/rejected`）正确。
- **Trigger**：其他终端/客户端决议 permission → sidecar 扇出 `permission.replied` → MainShell.vue:980 前缀匹配转发 `cards.onEvent`（:982，路由本身正常）→ `:397` `RESOLVE_TYPES.has('permission.replied')` = false。
- **Evidence / Reproduction**：`reproductions/g7_permission_ghost.test.ts.bak` 3 用例——真实帧名：卡片不移除 **且 3s 后 `getPermissions` 零调用**（连兜底重拉都不触发——`scheduleRefresh()` 在 :423 只在命中分支内，q/p 帧不进 digest，无其它收敛通道）；v2 形态同断链；幽灵名阳性对照移除正常。
- **Expected Behavior**：`permission.replied` 命中 RESOLVE_TYPES → 乐观移除 + 节流重拉兜底。
- **Actual Behavior**：整帧静默忽略，卡片滞留至任意其它 resolve 类帧（如 question 决议）双 lane 重拉顺带治愈，或页面刷新。
- **Root Cause**：4.5.0 帧名纠正未同步客户端；既有测试（usePendingCards.test.ts:392-435 等 6+ 用例）全部钉在幽灵名上——同源误解绿灯。
- **Impact**：多终端场景权限卡体验破坏；用户可能在已决议卡上误操作（POST replay 无害但困惑）。
- **Recommended Fix**：`RESOLVE_TYPES` 改为 `['permission.replied', 'question.replied', 'question.rejected']`（v2 经既有 normalize 剥段自动命中）；测试全部改真实帧名 + 增反向用例（`.resolved` 必须忽略，防幽灵名回归）。
- **Adversarial Review**：Agent 4 CONFIRMED（独立核 MainShell 转发链 + 本机回复另有 MainShell.vue:537-544 本地移除路径 → 影响面精确限定为外部决议）；主 agent 完成 onEvent 全路径第一手复核与行为级复现。

### CQ-003 — session_idle 交接门不校验 unfinished streamOwned part（终态合并窄偏离）

- **Severity**：P3（窄窗口：fresh page 陈旧或无可渲染 part 时，未经 `/full time.end` 收口的 part 文本被交接清空）
- **Confidence**：0.8（STATICALLY_PROVEN 链路 + 未构造出终稿丢失实例）
- **Location**：`src/components/chat/handover.ts:30-42`（谓词无 unfinished 判据）+ `ChatView.vue:1370`（liveDone 后不再启动 closure /full）+ `useTokenStream.ts:262-276`（晚归 /full 被 mid 检查拒绝）
- **分析**：「live 永驻」被证伪（session_idle → liveDone → fresh 证据 → clearLive 全清）；skeleton 恒内联 TextPart.text（skeleton.py:955-963）保证常规路径终稿不丢。剩余风险 = Agent 4 指出的窄窗口。正常主链（/full 先行收口 → adoptFinalParts → liveDone）不受影响。
- **Recommended Fix**：交接门增加「无 unfinished streamOwned 或已过 idle 终态检查」条件（与 /full trailing 配合），或接受为设计取舍并注释钉死。
- **Adversarial Review**：Agent 4 DOWNGRADED（P2→P3），主 agent 复核 handover.ts 谓词确认。

### CQ-004 — partEventRevision strict `>` 去重未实现（契约漂移，当前栈无故障路径）

- **Severity**：P3；**Confidence**：0.85
- **Location**：`src/composables/useTokenStream.ts:29`（仅注释）——payload 字段全仓零消费
- **分析**：契约 CLIENT_CHANGES:604 明确要求（与 seq 正交，:586）；但当前 sidecar 下构造不出「新 seq、旧 partEventRevision」的合法序列（budgets.py:80-101 per-key 递增 + config.py:146-155 容量约束 + snapshot 族 v4 不发 → 仅 delta 携带）。未来实现必须 fail-open（frames.py:65-70/95：字段可缺席）。
- **Recommended Fix**：随 CQ-001 的 delta 分支改写一并实现 `(mid,pid)` 键域 strict `>` 去重 + 生命周期回收；或先补契约测试钉死等价性声明。

## 6. Architecture & Maintainability Observations

- **OBS-1（P2 观察）**：`useMessages.ts` 1933 行集中 7+ 子系统状态机（since 差分/barrier/冻结/即时恢复/T5 tick/P6 退避/β 收口）；`gen!==epoch||seq!==refreshSeq` 校验模式 25+ 次；`bumpSeq()`（:483-502）原子切换点耦合 9 个状态条目——新子系统迭代风险持续累积。建议：liveClosure coalescer 可提取独立 composable；中期拆分同步引擎。
- **OBS-2（P3 观察）**：`V4_CAPABILITY_KEYS`（protocol.ts:238-243）注释自称「§3.1 四键全集」，实际契约已 7 键（+messagesSince/fileRaw/tokenFrameSeq）。无运行时影响（union 仅服务 v4FeatureEnabled，消费的 globalSessions/sseReplay 皆在），但注释失真误导后来者。建议更正注释 + 视消费需要补键。
- **OBS-3（P2 观察）**：**无 CI**（.github/workflows 不存在）——2288 测试全靠本地手动跑。CQ-001 类「跨仓契约漂移 + 测试同源误解」正是 CI 缺位的典型产物。建议：最小 GitHub Actions（pnpm test + build）+ 可选跨仓合同测试。
- F-026 分层合规（A1-05）：β 协同为观察者模式，无违规。ChatView.vue 1903 行模板/逻辑失衡（A1-07）为已知债。

## 7. Rejected Hypotheses

- **RH-001**（A1-03）：streamOwned/restOwned 双 Set 账本可被污染 → 误丢正常流帧。**驳回**：BLOCK-2 交集过滤（:269）+ clearLive/adoptFinalParts 全同步无竞争，无法构造污染序列（Agent 4 复核同意 + 主 agent 读 :238-276 确认）。
- **RH-002**（C2-05/Agent 2）：「permission.resolved 无 bug」。**驳回**：Agent 2 只验证了归一化命中幽灵名集合，未验证帧名真实性——被 CQ-002 的 sidecar 源码证据与行为复现推翻。
- **RH-003**（Agent 3）：tsconfig 非全 strict。**驳回**：`@vue/tsconfig` 继承已含 strict:true（Agent 4 核实）。
- **RH-004**（Agent 3）：useTokenStream.test.ts 缺 clearSyncTokens 清理。**驳回**：类别错误——该函数属 useMessages 模块，其测试已清理（:95-99）。
- **RH-005**（/full 失败 + session_idle 交互，「live 永驻」形态）：见 CQ-003——强形态驳回，弱形态降级保留。

## 8. Inconclusive Investigations

- **IC-001**：`/full` 收口读失败（网络闪断）且此后无 revision 事件、session_idle 未到 → 终态延迟窗有多宽？T5 60s fallbackTick 是否必然触发 candidate？——静态分析倾向「有界」，未运行验证。建议随 CQ-001 修复补集成用例。
- **IC-002**：CQ-001 修复后，「advisory token_memory_limit 后被逐 part 增量静默停止 → part.updated → /full 收口」全链路（Agent 3 盲区 3 组合场景）需回归验证。
- **IC-003**：跨消息 flight 取代精确时序（m1 取代后 m1 迟到帧整包丢弃）——门控发现但测试未钉死（Agent 3 盲区 8）。

## 9. Tests / Build / Tooling Results

- 基线：93 files / 2288 tests 全绿；vue-tsc -b + vite build 成功（详见 §4）。
- 增量测试真实性：全 A 级（零 tautology；fake timers 语义忠实）——**唯一例外是 CQ-001 揭示的「非法 wire 形态初始化」系统性问题**（v4 实例 + v4 不存在的 snapshot 前导，波及 useTokenStream.test.ts 大部分用例）。
- 工具链：vitest 4 + happy-dom；vue-tsc；无 ESLint；无 CI（OBS-3）。

## 10. Coverage and Blind Spots

- 覆盖：α/β 契约行为 ~95%（Agent 3 矩阵）；跨仓 sidecar 源码对照（帧构造/抑制路径/能力配置）。
- 盲区：① 合法 v4 wire 形态下的端到端流式行为（CQ-001 直接证据——全部既有测试被非法初始化污染）；② 权限卡真实帧名端到端（CQ-002——测试钉幽灵名）；③ UI 组件层/非同步模块未深审；④ 运行中 sidecar 实例版本未直接探测（以源码 + 部署通知为准）。

## 11. Prioritized Remediation Plan

1. **CQ-001**（P1，~0.5 天）：delta 分支首认领 + snapshot 分支处置 + **全部 useTokenStream 测试改写为合法 v4 wire 形态** + CQ-004 的 partEventRevision 去重（同分支顺带）。`pnpm test && pnpm build` 后即时恢复流式动画。
2. **CQ-002**（P1，~0.5 小时）：RESOLVE_TYPES 帧名修正 + 测试改真实名 + 反向用例。
3. **OBS-3**（P2，~0.5 天）：最小 CI（test + build）。
4. **CQ-003**（P3）：交接门 unfinished 判据（或注释钉死取舍）；IC-001/002/003 回归用例补齐。
5. **OBS-1/2**（观察项）：注释更正；useMessages 拆分排期。

## 12. Audit Integrity

- 最终 `git status --short`：仅 `?? docs/automatic/`（本审计产物）+ `?? docs/plans/`（审计前已存在）——**无任何生产代码修改、无临时实验残留**。
- 复现测试：写入 `src/composables/__audit_repro_*.test.ts` 运行通过后即移出至 `docs/automatic/.work/<RUN_ID>/reproductions/*.bak`（保留证据，脱离 vitest 搜集范围）。
- HEAD 未动：9343c76（与初始基线一致）；未执行任何破坏性 git 操作。
- 子 agent 全部只读；唯一写操作为本报告与工作目录笔记。

---

*审计耗时约 50 分钟（远低于 3 小时上限——两个 P1 均在前 40 分钟内闭环 VERIFIED，剩余时间用于反证与收尾，未制造无价值工作）。*
