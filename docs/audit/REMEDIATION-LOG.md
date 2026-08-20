# oc-webui 审计整改执行日志（REMEDIATION-LOG）

> 依据：`docs/audit/REMEDIATION-PLAN.md` v1.2（门控终版）。本日志由无人值守执行 agent 写入。

## 0. 启动前置条件核查（§0）

### 0.a 首轮中止记录（2026-08-20 23:23–23:26 CST，历史事故节）

执行时点：2026-08-20 23:23–23:26 CST。记录起始 HEAD = `64465134a4962138f40c1fcaa7ede4fbc8d95448`（= 编排者交代值，一致）。

| 时刻 | 事件 | 证据 |
|---|---|---|
| 23:23:4x | 首次 `git status --porcelain` **非空**（与编排者交代的「工作区干净」矛盾）：`M ChatMessageList.test.ts / PartCards.test.ts / ToolCardShell.test.ts` 三个测试文件 | `git status --porcelain` |
| 23:22:26 | 三测试文件 mtime——即首查前 **约 1 分钟** 才被写入 | `stat` |
| 23:23:24 | 针对性跑三个测试文件：**4 failed / 36 passed**。失败原因：测试期望 HEAD 源码不存在的行为（`ToolCardShell` 根节点 `<button>`、`tool-card__icon--fixed` 类、chevron 唯一提示、`getExpand` 返回含 `category/messageID/partID` 顶层字段的形状）——属**测试侧先行、源码侧缺失的半截改动** | vitest 输出 |
| 23:25:44 | 90 秒观察窗复查：git status **新增** `M PartCards.vue`、`M ToolCardShell.vue`；`PartCards.test.ts` mtime 更新为 **23:24:34** → **外部写入仍在持续** | 复查输出 |
| — | 全程 HEAD 未变（无新 commit）；`git stash list` 为空 | — |

判定：触发 §0.1 停止规则（外部并发写入证据成立），立即停止、零源码改动、零 commit；仅写入本日志。程序偏差：首轮诊断用过一次 `npx vitest run`（实际解析至项目内 node_modules，零副作用）——违反「禁裸 npx」，后续一律 `npm test` / `node_modules/.bin/`。

### 0.b 重启核查（2026-08-21，新基线）

- 编排者告知：外部会话已中止；其 5 文件遗留改动经核验为**已完成状态**（首轮观察到的 4 failed 为写入中间态；orchestrator 23:28 复跑全量 1462 用例全绿 + build 通过），已由控制面 commit **86fc56c** 落库（不计入六批）。
- §0.1 重验：HEAD = `86fc56c`；`git status --porcelain` 仅 `?? docs/audit/REMEDIATION-LOG.md`（本 agent 首轮事故记录，预期存在）→ **通过**。
- §0.2 门控：APPROVE（不变）。
- §0.3 批闸基线（orchestrator 23:28 实测，采用为对照）：`npm test` = 69 文件 / **1462 用例全绿，10.9s**；`npm run build` 通过（主分块 `dist/assets/index-*.js` **1175.52 kB / gzip 275.90 kB**）。
- 86fc56c 改动面：PartCards.vue / ToolCardShell.vue / ChatMessageList.test.ts / PartCards.test.ts / ToolCardShell.test.ts（5 文件，114+/62-）；commit 正文确认无 getExpand 返回形状改动 → 不影响 F-008 契约面。

## 2. drift 重验表（§2，基线 HEAD=86fc56c）

判定口径：**存续**＝符号/文本锚点在位（行号漂移不影响）；**已消解（外部）**＝外部 commit 完整实现（经完整性核验）；**语义漂移**＝位置/集合/形状变化但发现语义等价成立（附重定位锚点）；**前提失效**＝反证成立。

| ID | 判定 | 证据锚点（HEAD=86fc56c 实测） |
|---|---|---|
| F-001 | **已消解（外部 c33574b）** | protocol.ts:338 `time?: {created?: string\|number; …}` + wire 实测注释；useRecentSessions.ts updatedTs / useSessionList.ts:68 sessionUpdatedAt 均经 utils/time toTs 三态归一；time.test.ts 等回归已加。终态=resolved-by-external-commit；类型收紧残差归 F-018 |
| F-002 | 存续 | V3_QUERY/V3_ENVELOPE：endpoints.ts + protocol.ts 在位（台账 connect.ts 路径有误，见 F-005） |
| F-003 | 存续 | protocol.ts:211 「selectedWireVersion 恒 3」三句注释在位 |
| F-004 | 存续 | health.ts:11 示例 `"api_version": 2` / :59-64 双视图注释在位 |
| F-005 | 存续（路径漂移） | connect.ts 实际在 **src/sse/connect.ts**（非 src/api/）；B2 以文本锚点「today's sidecar / id:」重定位 |
| F-006 | 存续 | useTokenStream.ts:23 slimapi.meta 注释 / :24 递增信任 / :306 同款，三处在位 |
| F-007 | 存续 | readiness 逻辑仍散于 endpoints.ts（sessionPostActionsEnabled:170 内联 + 协商门闩:217）；共享单点分类未建 |
| F-008 | 存续（消费点扩为三处） | getExpand 消费点 grep 实测 = ExpandCard.vue + DiffTab.vue + **PartCards.vue（86fc56c 新增）**；B3 实施覆盖全部三处；expand 能力探测仍缺失 |
| F-009 | 存续 | errorCopy.ts:50 兜底「发生未知错误：」在位（真实路径 src/api/errorCopy.ts） |
| F-010 | 存续 | ChatMessageList.test.ts:85 `selectedWireVersion: 2` 在位（86fc56c 未触碰该行，仅改 456-470 展开断言区）；MainShell.test.ts:106 health fixture `api_version: 2` 在位 |
| F-011 | 存续 | endpoints.ts:864 normalizeStatusMap / :867,:874,:901 foldStatusEntries 在位 |
| F-012 | 存续 | client.ts:228 pickErrorPayload 定义 / :267 调用在位 |
| F-013 | 存续 | protocol.ts:496-497 PromptInput @deprecated 别名在位 |
| F-014 | 存续 | protocol.ts:294-300 v2/v3 恒 undefined 注释 + degraded 形状在位 |
| F-015 | 存续（ChatView 路径漂移） | endpoints.ts:795 projectProviders / :821-824 limit 投影在位；「等恢复」注释在 **src/components/chat/ChatView.vue:578** |
| F-016 | 存续 | useSessionList.ts 557 行在位；MainShell.vue 消费面 grep 实测 = directories(:331)/directoriesState(:331)/onDigest(:558)/onResync(:515) 四出口，其余产物零消费——与台账一致 |
| F-017 | 存续 | apiGet 生产零引用（client.test.ts:4/65/83/108/130 测试引用，删时同步） |
| F-018 | 存续（残差确认） | protocol.ts:379 `lastUpdated?: string` / :467 `archived?: boolean` / :77 FileDiff 全开放 `[key: string]: unknown`；live-probe.md:32 实测 `archived: NUMBER\|null`（epoch-ms number 系） |
| F-019 | 存续 | usePendingCards.ts:100-136 applyEnvelope/authoritativeDirectories 在位（缺键分支语义待 B3 对照契约自查） |
| F-020 | 存续 | useTokenStream.ts:273-303 resync 分档在位：session_idle 特判已有，其余 reason 走 clearLive+onResync；token_memory_limit 未特判（注意其不在 v4 冻结四值域内，B3 以 design-token-stream 文档定夺） |
| F-021 | 存续 | protocol.ts:213 V4_CAPABILITY_KEYS 四键；endpoints.ts:120 v4FeatureEnabled 唯一生产消费=:217 globalSessions；sseReplay/qpImmediateFull/auxiliaryFilters 生产零消费（sse/replay.ts:29 是 SSE meta 帧线级探测，非 health 静态键） |
| F-022 | 存续 | endpoints.ts:648-657 getExpand 参数序 v 非第一在位 |
| F-023 | 存续 | errorCopy.ts:4-8 thin_route_not_found ∈ MALFORMED_RESPONSE_CODES → 「服务响应异常」 |
| F-024 | 存续 | client.ts:177 withRetry（:29 注释、client.test.ts:447 测试在位） |
| F-025 | 存续（部分预提取+路径漂移） | ChatView.vue（**components/chat/**）:583 resolveContextLimit 已是模块级纯函数但**未导出、零测试**；session_idle 交接门仍内联（:820-993 区域）；残差=导出+可测化 |
| F-026 | 存续（集合扩大） | 组件直连 api 集合 grep 实测含 PartCards.vue（86fc56c 后新增）等；B4 成文「允许直连」时以实况为准 |
| F-027 | 存续（路径漂移） | StopConfirmDialog 迁至 **components/chat/**；四模态 RenameDialog / StopConfirmDialog(chat) / SessionConfirmDialog / FolderPickerDialog 全在位。观察项（不扩项）：LinkProjectDialog.vue 亦含 var(--z-modal)（冻结前 e078af1 已存在，台账未列）→ 按 §2 仅记录 |
| F-028 | 存续 | codeCopy.ts textarea 分支在位 |
| F-029 | 存续（注意内部消费） | endpoints.ts:155 getCachedMode；sessionPostActionsEnabled:170 默认参数内部消费——删除时需改接线 |
| F-030 | 存续（a/b/c 三子项） | a: protocol.ts:243/250/276 「§2/§3 [草案]」在位（对照 evidence/contract-notes.md）；b: index.html 无 CSP 在位；c: vite.config.ts:22/26/30 三死代理在位 |
| F-031 | 存续 | README.md 在位待重写 |
| F-032 | 存续 | docs/v4-pending.md 在位 |
| F-033 | 存续 | src/api/ 无 health.test.ts；checkVersionGate 在 health.ts:190 |
| F-034 | 存续 | DiffTab.vue / UserMessageRow.vue（components/chat/）无对应测试 |
| F-035 | 存续 | docs/HANDOFF.md 在位 |
| F-036 | 存续 | DEPLOYMENT.md:19-21/26/34/51-53 三 legacy mount 在位；:34 已有「刻意保留（v2 回退）」说明——与 F-030c 删 vite 代理的表述张力在 B4 文档批统一收口 |
| F-037 | 存续 | DEPLOYMENT.md 发布纪律缺句在位 |
| F-040 | 存续 | renderer.ts:25-36 MarkdownIt/DOMPurify/shiki core+6 语言+2 主题全静态 import |
| F-041 | 存续（路径漂移） | ChatView.vue:515 rows computed / :541 renderMarkdown 无缓存 |
| F-042 | 存续 | MainShell.vue:73-77 mode-failed / :1089 recheck 可重探在位 |
| F-043 | 存续 | 前端确无 catalog TTL 代码（核验记有意决策） |
| F-044 | 存续（路径漂移） | src/sse/connect.ts:117/145/272 retryMs 内部不暴露 |
| F-045 | 存续 | endpoints.ts:1068 英文错误串在位 |

**ID 集合相等校验**：drift 表 43 ID（F-001..F-029 + F-030 + F-031..F-037 + F-040..F-045）≡ 台账 90-findings-register.md 43 项 —— 程序化比对通过（见 B1 批记录）。

**drift 结论**：已消解（外部）=1（F-001）；前提失效=0；语义/路径漂移=6（F-005/F-008/F-025/F-026/F-027/F-041 附带 F-015/F-044 路径注记）；其余存续。无新 P0/P1；新观察项 1 条（LinkProjectDialog 模态形状，P3 级，仅记录不扩项）。

---

## 批次执行记录（B1–B6）

*（逐批补写）*
