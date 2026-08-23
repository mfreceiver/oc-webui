# oc-webui 审计整改执行日志（REMEDIATION-LOG）

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/REMEDIATION-LOG.md。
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

### B1（drift 表 + F-018 + F-016）— commit 010011e（2026-08-21）

- 范围：REMEDIATION-LOG.md（本文件，含首轮事故节+drift 表）、F-018 三处类型收紧、F-016 useDirectories 剥离。11 文件，364+/1415-。
- F-018：protocol.ts FileDiff（:77 区域）全开放→24 命名候选列；DirectoryEntry.lastUpdated string→number；DigestPayload.archived boolean→number（epoch-ms 系，live-probe.md:32 `time:{created,updated,archived}` 全 NUMBER 实测佐证）。
- F-016：新建 src/composables/useDirectories.ts（directories/directoriesState/onResync 三出口+5000ms trailing 合并+F7 dirsSeq 守卫+F4 三态；onDigest 出口经核验不承担目录刷新（digest→scheduleRecovery('status') 仅刷 status；目录缓存回填由 MainShell 帧入口 recordSidDirectory+useRecentSessions 骨架精拉双通道独立承担）故不保留）；MainShell.vue 接线；删 useSessionList.ts/.test.ts；4 文件 10 处注释引用批量更新。useDirectories.test.ts 7 用例（含启动/resync 零 getSessions 断言）。
- F-001：终态 resolved-by-external-commit（c33574b，drift 表记）。
- 批闸：vue-tsc --noEmit 零错误；npm test 69 文件/1423 用例全绿 15.2s（对 1462 基线净 -39：-45 useSessionList 用例+8 新增-2 调整）；npm run build 991ms 主分块 1172.21 kB/gzip 275.04 kB（基线 1175.52/275.90）。

### B2（17 项：F-002/F-011~F-017/F-024/F-029/F-003~F-006/F-010/F-014/F-015/F-025/F-022/F-030a/F-030c）— 2026-08-21

- 13 改动文件+4 新增（contextLimit.ts/.test.ts、handover.ts/.test.ts），251+/711-。
- **F-002**：V3_QUERY→WIRE_QUERY_KEYS、V3_ENVELOPE→PAGE_ENVELOPE_KEYS（protocol.ts ×3、endpoints.ts ×15）；grep `V3_QUERY|V3_ENVELOPE` 全仓 src/ 零命中（验收实测）。
- **死代码删除（零引用证明，grep 全仓 src/）**：
  - F-011 normalizeStatusMap+foldStatusEntries+PAGE_ENVELOPE_KEYS.items 防御分支：全删，零命中；getSessionStatus 改裸 Record 直收（rev4 §4.3 不 envelope 化），三旧形态用例合并为一个 fail-closed 用例。
  - F-012 pickErrorPayload 嵌套 {error:{code}} 防御分支：删分支保函数（flat §8.1）；client.test.ts 无嵌套用例。
  - F-013 PromptInput 别名：删 export，注释记 F-013；TextPromptInput 活类型保留。
  - F-017 apiRequest/apiGet/buildApiHeaders/mergeRequestHeaders/RESERVED_HEADER_NAMES：删（client.test.ts 同步重写，header 断言改经 apiErrorFromResponse 直测）；墓碑注释留档。
  - F-024 withRetry/sleepSeconds/WithRetryOptions/DEFAULT_MAX_RETRIES/RETRY_WAIT_CAP_SECONDS：删函数+常量+类型+describe('withRetry (F3)') 7 用例；墓碑留档。
  - F-029 getCachedMode 导出：删；sessionPostActionsEnabled 默认参数改模块级 `= cachedMode` 引用（调用时求值语义不变）。
  - 残留命中核验：pickErrorPayload（活函数 F-012 保留）、withRetry/apiRequest/apiGet/getCachedMode（仅墓碑注释）、PromptInput（仅 TextPromptInput 活类型与注释）——无活引用。
- **注释修正**：F-003 protocol.ts V4_CAPABILITY_KEYS 头注删「恒 3」句；F-004 health.ts 示例+字段注整体换 live-probe 补-1 v4 单视图（slimapi_contract:4/api_version:4/accepted:[3,4]）；F-005 sse/connect.ts lastEventId 注释改 v4 §7.1 C-060（id: 帧恒有）；F-006 useTokenStream 三处（slimapi.meta 首帧协商/partEventRevision→SSE id seq）。
- **F-030a 节号成批校正**（对照 evidence/contract-notes.md 冻结副本）：versions=§3.1、页 envelope=§4.1（sessions/status 不 envelope 化 rev4 §4.3 句保留）、directory=V3-004/§5、digest=§7.4、SSE 消息帧=§7.2；protocol.ts 6 处+endpoints.ts 1 处+useMessages.ts 2 处。
- **F-010 mock 失真**：ChatMessageList.test.ts:84-85 mode:'v4'/selectedWireVersion:4；MainShell.test.ts health fixture 改 slimapi_contract:4/api_version:4/accepted:[3,4]/clientMin:3/clientMax:4+gatePass/gateFail 断言同步。
- **F-014**：SessionsPage.degraded `?: true`→`?: boolean`（头注记 §4.1 发布态可选 vs §13.1 修订后 required 张力；消费判据 degraded!==true 不变）。
- **F-015**：projectProviders limit 投影改三子键 {context,input,output} 逐子键「非负有限整数→收，其余省略；三键全缺省→无 limit 键」——**行为修正**：原 limit.context 非有限数值 fail-closed malformed 改为逐子键省略（providers-projection-v2 容错语义），旧畸形用例改写为 int-else-omit 断言+新增「limit 无 context」「limit 无 output」用例；protocol.ts ProviderModelEntry.limit 同步三子键；ChatView.vue 删「等恢复（已反馈 sidecar）」过时注释改中性兜底描述。
- **F-025**：resolveContextLimit+FALLBACK_CONTEXT_LIMIT 提取至 src/components/chat/contextLimit.ts（导出）；交接门谓词提取至 src/components/chat/handover.ts isLiveHandoverSettled（七条件与原 computed 逐字一致，仅提取零改动）；ChatView liveHandover computed 改调谓词；新增 contextLimit.test.ts 6 用例+handover.test.ts 8 用例。
- **F-022**：issueModeGet 键序按 §14 canonical 重排——v 第一、directory 第二、业务参数其后（原业务参数→v→directory）；getExpand 用例追加键序断言 ['v','directory']。影响面：全部 GET URL 键序（服务端解析与顺序无关，无功能影响）。
- **F-030c**：vite.config.ts 删 /session /question /permission 三死代理（留注释记 F-030c 与 DEPLOYMENT 收口引用）。
- 批闸：vue-tsc --noEmit 零错误（类型检查通道取 npm run build 内含 vue-tsc -b，二选一以 build 为准，本批两者均过）；npm test **71 文件/1421 用例全绿 10.1s**（对 B1 后 1423：-7 withRetry 用例+6 新增-1 合并调整）；npm run build **788ms 主分块 index-CUnb36Fb.js 1171.73 kB**（B1 后 1172.21 kB，-0.48 kB；gzip 估算口径同量级）。
- 范围核对：git diff --stat 17 文件全部落在 B2 清单内（client/endpoints/protocol/health/connect/useMessages/useTokenStream/ChatView/ChatMessageList.test/MainShell.test/vite.config+4 新增模块文件），无越界。


### B3（8 项：F-007/F-008/F-019/F-020/F-021/F-033/F-034/F-042）— 2026-08-21

- 15 改动文件+5 新增（readiness.ts/.test.ts、health.test.ts、UserMessageRow.test.ts、DiffTab.test.ts）。
- **F-007 readiness 共享单点分类**：新建 src/api/readiness.ts——READINESS_FEATURE_IDS（C-030 U 十项冻结）+classifyReadiness（C-033 七矛盾，确定性判定序 ④形状→②required≠U→③未知 ID→①ready 子集不一致→⑥expand 形状→⑤expand/readiness 双向一致→⑦post-actions 依赖；caps4 缺席=4.0.0 旧 sidecar 非矛盾）+optInFeature（C-032 三条件公式，矛盾→恒 false+console.warn 上报（warn 去重））+warnReadnessContradiction。endpoints.ts：sessionPostActionsEnabled 改接 optInFeature（矛盾→回 PATCH/DELETE modeWrite 4.0.0 通道，fail-close 语义落地）+新增 snapshotMode() 只读导出（getCachedMode 合法继任者）。readiness.test.ts 24 用例：七条件逐条（含①双向/⑤双向/⑥三形）+合法形状三态（4.0.0 无 readiness/全量满足/部分满足）+optIn 四态+expand 门四态+辅助函数。endpoints.test.ts：POST 等效路由 fixtures 重写为 C-030 合法形状（required=U 全集；satisfied 含 ⑦ 依赖对、不含 expand→ready=false 自洽）+新增集成用例「⑦ 矛盾→PATCH+warn C-033 条件 7」+单元四态（含 ④ readiness:'broken'→false+warn）。
- **F-008 expand 能力探测**：expandCapabilityGate（readiness.ts）——C-021 恒读 capabilities["3"].expand（12 类目+fragmentMaxBytes 形状校验）+C-033 矛盾前置 fail-close；不可用/矛盾→不发送 expand 请求+确定性 UI 降级（无重试）。三消费点全覆盖（执行时 grep 重验，drift 表判定的 PartCards 新增点一并纳入）：ExpandCard.vue（新增 unavailable 态+404 thin_route_not_found→getMessageFull /full 回退 extractFullPartText 提取，提取不到走 unavailable；/full 亦失败→failed 可重试）；PartCards.vue fetchOmittedThinking（gate 前置保持折叠+thin_route→/full 回退）；DiffTab.vue expandDiffs（gate 前置→diff-unavailable 灰字+thin_route→unavailable 不重试）。辅助：isThinRouteNotFound/extractFullPartText（防御提取 text/output/error/snapshot/url 顶层与 data 内）。测试：readiness.test.ts 门四态+ExpandCard.test.ts 新 3 用例（gate null 不发请求/thin_route→/full 提取/提取不到降级）+DiffTab.test.ts 新 2 用例。
- **F-019**：usePendingCards applyEnvelope 前置 authoritativeDirectorySet 三条件自查（V3-030）——authoritativeDirectories===null 时 ①truncated===true ②errors 非空 ③discoveryComplete===false 任一命中→退化为 partial 合并（items 目录集外旧卡保留）；usePendingCards.test.ts 新 4 用例（三条件各一+三条件皆不命中回归锚定全量替换）。
- **F-020**：useTokenStream resync 分档——token_memory_limit 分支（V3-032：服务端弃流）clearLive+游标双清（外层+parser）+stopConnection/startConnection 主动重连；不上抛 onResync（恢复由重连后权威基线重放承担）；不标记 truncatedParts（重放同 partID snapshot 需接纳）。useTokenStream.test.ts 新 2 用例（token_memory_limit 四断言+reconnect_no_replay 对照组）。
- **F-021**：endpoints.ts 新增 sseReplayEnabled()（v4FeatureEnabled('sseReplay') 协商层记录）；ChatView replayDegraded computed→ChatMessageList 新 prop replayDegraded+弱化常显提示（message-replay-degraded，流式期间显示）；protocol.ts V4_CAPABILITY_KEYS 三静态键容忍缺失注释化（globalSessions 硬门闩/sseReplay F-021 消费/auxiliaryFilters+qpImmediateFull 零消费容忍）；无主观关闭分支（唯一关闭途径=能力探测结果）。ChatMessageList.test.ts 新 1 用例。
- **F-033**：新建 src/api/health.test.ts（此前不存在）——checkVersionGate 八用例边界表（区间内/边界值 min=max 含端点/区间外双向/词法非法 空串+NaN/accepted 长度不足/sidecar.ok=false/缺失字段 server+sidecar/错类型 字符串数字+min>max 倒置）+compareVersions 邻接锁定；纯函数直测零 mock。
- **F-034**：新建 src/components/panes/DiffTab.test.ts 7 用例（统计条/空态/降级态/成功+手风琴展开/失败重试/F-008 gate 不可用/thin_route）与 src/components/chat/UserMessageRow.test.ts 5 用例（纯文本转义/footer 拼接缺段省略/task XML 通知整行/混合行气泡内降级零丢失/tokenStreaming 透传）——DiffTab 覆盖 F-008 降级态要求达成。
- **F-042**：核对 MainShell.vue mode-failed→recheck 重探路径在位（:73 Phase 类型/:1093 注释/:1110-1118 fail 链）——零改动，记录确认。
- 批闸：npm test **75 文件/1481 用例全绿 12.0s**（对 B2 后 1421：+60 净新增）；npm run build **695ms 主分块 index-BcVVYPp-.js 1177.11 kB**（B2 后 1171.73 kB，+5.38 kB——readiness 模块+三消费点门与回退代码；类型检查通道=build 内含 vue-tsc -b，本批通过）。
- 范围核对：git status 20 文件（15 M+5 ??）全部落在 B3 清单内，无越界。

### B4（7 项：F-031/F-032/F-035/F-036/F-026/F-037/F-043）— 2026-08-21

- 5 文档文件（README/DEPLOYMENT/HANDOFF/v4-pending/v4-adoption-plan），零代码改动。
- **F-031**：README 重写——v4-only 单模（readiness 能力协商入功能列表）；用例数/包体用执行时实测（1481 tests/75 files；主分块 1177 kB/gzip 273 kB=272,983B）；目录结构换现组件名（chat/panes 分层、api/readiness、useDirectories 等）；快速开始保留 pnpm 工具链与 tailscale serve 入口；文档表更新（HANDOFF 标历史快照、v4-pending 入列）。
- **F-032**：v4-pending 五处销账——§一 2026-08-20 探测段标注历史快照+补 2026-08-21 销账段（sidecar 4.4.0、readiness 十项全集、修订三 providers-projection-v2 已发版、版本线已切 4.x、readiness.ts 指针）；§二 P3 已实施/P4 已切/P6a v4 全覆盖；§五 digest changed 字段「已消费」（changed-refinement useRecentSessions 定向精拉代码锚点）；§六.1/六.2 划线销账（随 F-016 useSessionList 退役）。v4-adoption-plan.md:4 探测基址补 https:// 前缀（caddy tls internal）。
- **F-035**：HANDOFF 顶部加历史快照横幅（冻结于 2026-08-17/HEAD 77a0aae；冷启动入口改 README+DEPLOYMENT+CHANGELOG+v4-pending；决策记录 D1–D9+m4-plan D10–D12 有效）；D9 行标注「仍生效」（无前缀 /file 屏蔽不变，文件浏览经 /slimapi/file 与 D9 不冲突）；:105 M4C/D12 遗留行标注「已实施」（FilesTab）。
- **F-036**：DEPLOYMENT :34 重写为三条 legacy mount 删除依据（v2 回退分支已随 v4-only+D7 失效、恒带 /slimapi 前缀、F-030c dev 代理同款已删；运维移除属人工操作本文档只改文档）+§2 serve 命令块注记「新部署可不配置这三条」；基址 HTTPS 核对：DEPLOYMENT 本身已是 https://192.168.3.197:14095（无需改），v4-adoption-plan 基址已随 F-032 同步。
- **F-026**：README 目录结构节下新增「分层规则」小节——「组件允许按需直连 api 层读端点」定为规范（9 组件清单引用），边界=读端点/纯函数可直连，写路径/带生命周期状态必经 composable；不为此重构。
- **F-037**：DEPLOYMENT §3 补发布纪律一句（release commit 应打 tag，版本线 4.1.0 起已遵循，历史不回补）。
- **F-043**：核验前端确无 catalog TTL 代码（grep src/ TTL/300 零命中——useCatalogs/endpoints 仅注释性文字）→ 有意决策现状确认记日志；HANDOFF §3.1 catalog 缓存段与 :72 遗留行措辞澄清（300s TTL 完全属 sidecar 行为、前端零 TTL 代码、5 分钟窗口由 sidecar 决定前端不可缩短）。
- 交叉引用一致：README 1481/75 与 B3 批闸实测一致；包体 1177/273 与 build 输出一致（272,983B）。
- 批闸（防意外）：npm test 75 文件/1481 用例全绿 13.0s；npm run build 734ms 主分块 1177.10 kB/gzip 276.64 kB（零代码改动，体积波动为构建器 chunk 排布噪声）。范围核对：git status 5 文件全部在 B4 清单内。

### B5（6 项：F-009/F-023/F-028/F-027/F-044/F-045）— 2026-08-21

- 11 文件（9 M+2 ??）：errorCopy.ts/.test.ts、codeCopy.ts/.test.ts、新建 DialogShell.vue/.test.ts、四模态（RenameDialog/StopConfirmDialog/SessionConfirmDialog/FolderPickerDialog）迁移、StopConfirmDialog.test.ts、visual-contract.test.ts。
- **F-009**：errorCopy.ts 错误文案映射补全对照 24-§1 三列表——新增 CONTRACT_CODE_COPY 12 码中文文案（session_not_found/auxiliary_unavailable/invalid_cursor/response_too_large/request_too_large/invalid_expand_category/expand_category_mismatch/expand_target_not_found/expand_source_too_large/expand_fragment_too_large/directory_not_allowed/invalid_file_path）+UPSTREAM_HTTP_PREFIX='upstream_http_' 模板族（`上游服务返回错误（HTTP ${N}）`）；expand 五码权威来源已核（sidecar 仓 v3-contract.md:197+CLIENT_CHANGES.md:32+INTERFACE_MAP.md:28）。errorCopy.test.ts 每码至少一条映射断言+thin_route_not_found 新文案+upstream_http_ 模板三例（502/404/429）。
- **F-023**：thin_route_not_found 移出 MALFORMED_RESPONSE_CODES（改 {malformed_response, invalid_response}）单列 THIN_ROUTE_NOT_FOUND='sidecar 版本过旧或路由不存在'（与 health.ts:331-338 译文对齐；消费点 readiness.ts isThinRouteNotFound 只认码不认文案不受影响）。分派序：V4_PROVIDER_COPY→CONTRACT_CODE_COPY→upstream_http_ 前缀→thin_route_not_found→RETRYABLE→network→upstream_unavailable→MALFORMED→兜底。
- **F-028**：codeCopy.ts handleCodeCopyClick 改复用 utils/clipboard copyText（保留 seq/opTokens 竞态守卫），删内联 navigator.clipboard?.writeText 分支——clipboard 不可用/拒绝/同步抛均走 textarea+execCommand('copy') 降级（原直接失败）。codeCopy.test.ts 重写 F-028 四用例（missing clipboard→textarea 降级成功/missing writeText→降级失败/rejection→回退成功/rejection+回退败→失败）+两旧 generation 用例适配。20 用例绿。
- **F-027**：新建 src/components/DialogShell.vue 共享壳（遮罩 fixed+var(--z-modal)+var(--scrim)/面板 surface-raised+var(--r-xl)+focus-visible focus-ring/Tab 圈闭=主动步进式：每次 Tab/Shift+Tab preventDefault+显式移焦含回绕，等价迁移前 StopConfirm 语义且不依赖浏览器默认移焦/mousedown.self→request-close/testid+role+labelledBy+maxWidth+panelClass 透传/open watch 挂摘 window keydown+onBeforeUnmount 兜底摘除）。四模态迁移：RenameDialog（Esc/Enter+pending 门控保留）、StopConfirmDialog（role=alertdialog+还焦 previousFocus 保留+testid='stop-confirm' 锚点保留零消费方测试改动）、SessionConfirmDialog（busy 门控+还焦保留）、FolderPickerDialog（panelClass 列表型覆盖：非 scoped max-height+flex 布局）。各模态自备遮罩/面板样式/Tab 圈闭代码删除。**StopConfirmDialog Tab 语义统一注记**：原实现为强制跳焦（首元素前向 Tab 也被拦截跳末位）——统一后为顺序步进+边界回绕（真实浏览器用户可感知行为等价：焦点不出面板；ChatComposer.test 7 用例+ChatView.test 1 用例+StopConfirmDialog.test 3 用例同步更新为统一语义断言）。tests/visual-contract.test.ts 追加 F-027 用例：DialogShell 四视觉常量正则断言+四迁移模态不再内联 z-index:var(--z-modal)（visual-contract 断言同步更新——原文件无模态结构断言，属新增锁定）。新建 DialogShell.test.ts 5 用例（渲染 body+aria 透传/alertdialog 覆盖/遮罩 mousedown.self/Tab 主动步进含回绕+disabled 不入序/open=false 监听摘除）。
- **F-044**：现状确认零改动——connect.ts retryMs 仍为内部退避变量不入 SseState（重连横幅无秒数为 HANDOFF M1 有意决策）。记录确认。
- **F-045**：现状确认零改动——composable 内部错误串（endpoints.ts:1039 write path requires… 等）仍英文直抛未接 errorCopy（HANDOFF M1 遗留「后续迭代」；与 F-023 互补面：F-023 收口的是 UI 层 copy 映射）。记录确认。
- 批闸：npm test **76 文件/1503 用例全绿 12.7s**（对 B3 后 1481：+22 净新增——F-009/F-023 文案断言+F-028 四用例+DialogShell 5+visual-contract 1-StopConfirm 语义改写）；npm run build **737ms 主分块 index-CGvOp48N.js 1178.07 kB/gzip 277.10 kB**（B3 后 1177.11，+0.96 kB）；类型通道=build 内 vue-tsc -b 通过（中途 build 曾抓出 confirmBtn 未用 ref 与 querySelector 泛型缺失两处 TS 错误，已修）。
- 范围核对：git status 12 文件（9 M+2 ??+日志）全部落在 B5 清单内，无越界。

### B6（3 项：F-040/F-041/F-030b）+ §4 收尾对账 — 2026-08-21

**F-040 shiki 懒加载（renderer.ts:27-36 十处静态 import 改动态）**
- renderer.ts：shiki core/engine/javascript 正则引擎/六语言（bash/javascript/json/markdown/python/typescript）/双主题（githubDark/githubLight）全部改 `import()` 动态加载（`Promise.all` 并行，`import type` 保留类型静态引用——编译期擦除不入 bundle）；`ensureHighlighter()` 保持 memoized 语义（失败不重试，与迁移前一致）；新增 `shikiLoadCalls()` 计数观测点 + `onHighlighterReady`/`offHighlighterReady` 就绪订阅（注册即回调已就绪态；失败不回调=降级态持续）。
- fence renderer：首遇**可高亮**代码块（已知语言 && 高亮器未就绪）`void ensureHighlighter()` 触发一次加载；纯文本/`plain`/未知语言（rust 等六语言之外）不触发；本轮降级纯文本，就绪后消费方失效重渲染补上高亮。
- 消费方预热改订阅（方案「一并改造」）：ChatView onMounted 的 `ensureHighlighter().then()` 改 setup 级 `onHighlighterReady` 订阅 + onUnmounted `offHighlighterReady` 摘除；StreamingText setup 同构（挂载零加载——普通文本会话不再拉取 shiki chunk）。
- 新建 src/markdown/renderer.lazy.test.ts（vi.resetModules 取新鲜模块实例，真实动态 import）：普通文本+无语言 fence+未知语言 fence 零 loader 调用；首遇代码块恰 1 次+后续不重复；降级（language-ts 转义纯文本）→就绪（shiki 双主题结构）重渲染；订阅三态（未就绪不回调/完成回调 true/已就绪即回调/摘除）。3 用例。
- 既有用例适配：StreamingText.test.ts T3-C4/C5 前置 `await ensureHighlighter()`（动态 import 链比静态多跳，就绪翻转晚于点击断言会重渲染清掉 feedback DOM——时序适配非行为变更，加载时序契约由 renderer.lazy.test.ts 专项锁定）。
- **构建验收（方案验收①）**：改造前后 build 实测——主分块 `index-*.js` **1178.07 kB（gzip 277.10）→ 466.50 kB（gzip 167.35）**，-711.57 kB（-60.4%）；shiki 全家拆为 10 个按需异步 chunk（core 111.87/javascript 174.82/typescript 181.07/python 69.94/markdown 59.32/engine-javascript 57.63/bash 41.47/github-dark 11.40/github-light 11.18/json 2.81 kB，合计约 721 kB，首遇代码块一次性加载）；主分块 grep 仅余 loader 胶水（chunk URL 引用+core 命名空间属性访问），实现体零残留。
- visual-contract：原文件无 renderer/shiki 静态断言（grep 证实），无可同步项——护栏⑤「visual-contract 断言静态 import 同步修订」以零断言零改动满足，记录确认。

**F-041 renderMarkdown 记忆化（ChatView rows 级）**
- 新建 src/markdown/renderCache.ts：`cachedRenderMarkdown(text, messageId)`——LRU Map 上限 500（命中重插+超容删首键，最旧先淘汰确定性）；缓存键=`renderer 代次:highlighter 代次\0消息稳定 ID\0完整 Markdown 文本`（全文直接入键禁短哈希；renderer 代次生产恒 0 留作未来失效通道；highlighter 就绪翻转=代次入键→旧条目全量 miss 一次性重建，模块自接线 `onHighlighterReady` 推进代次）；无稳定 ID 行直调不缓存。
- ChatView.vue rows computed：`renderMarkdown(next.text)` → `cachedRenderMarkdown(next.text, id)`（StreamingText 流式尾直调 renderMarkdown 不缓存——按 token 重渲是热点，缓存只会抖动，方案范围仅 ChatView rows）。
- 新建 src/markdown/renderCache.test.ts（vi.mock('./renderer') 计数替身+onHighlighterReady 捕获，不 mock 被测模块）——方案验收四数值断言：①未变消息重复渲染新增调用=0（全命中）；②单条内容变化仅该条重渲染+1；③就绪翻转全量重建新增调用恰=缓存条目数（3 条目→3 调用，≤条目数上界成立；翻转后稳定零新增；惰性失效下新旧两代共存 6 条目由容量自然淘汰）；④501 条超容最旧（m0）确定性淘汰、最新 500 命中零新增、m0 重入后 m1 成最旧再被淘汰；⑤无稳定 ID 每次直调；同 ID 不同文本不串位+renderer 代次同款失效。5 用例。
- 测试隔离适配：ChatView.test.ts file-link describe afterEach 补 `clearCacheForTests()`——该 describe 以 stubEnv 切换 file 链接开关，同一 (id,text) 在不同 env 下渲染结果不同，模块级缓存跨用例陈旧命中（生产行为无此场景：env 运行期不变）。

**F-030b CSP（预设终态=实施——浏览器候选命中）**
- 逐候选探测：`command -v chromium`（MISS）/`chromium-browser`（MISS）/`google-chrome`（**HIT /usr/bin/google-chrome**）——命中即用，进入浏览器级冒烟。
- 冒烟装置（零新依赖）：node 24 原生 http/https/WebSocket/child_process——静态服务 dist/ + `/slimapi/*` 流式反代真 sidecar（https://192.168.3.197:14095，SSE pipe 透传）+ google-chrome `--headless=new --remote-debugging-port` CDP 驱动（Runtime.evaluate/Page/Log/Network 域）。
- 冒烟流程：CSP 版 build（index.html meta）→ 页面加载（appMounted ✓ title=OC-WebUI v4.6.1）→ 预置收藏 localStorage（`oc-webui:project-favorites`——空收藏时 useRecentSessions.refresh() 按 API 设计直接 clearData 不发请求，预置后才走全局列表链）→ 重载 → 会话列表渲染（sessionRows 2-7）→ 逐会话点开（`[data-testid="session-select"]` click）→ 消息渲染（messageRows 53-62）。
- **五项验收全过**：页面加载 ✓；API 面（/slimapi/versions、health、directories、sessions、sessions/status、messages、agent、command、config/providers 全命中）✓；**SSE token 流（GET /slimapi/sessions/{sid}/stream 命中）** ✓；**动态 shiki chunk 加载（/assets/core-*.js 异步分块在 CSP 下成功加载，页面内动态 import 返回 ok）** ✓；**零 CSP violation（Runtime console+Log.entryAdded+Network.loadingFailed+chrome stderr 四通道 0 条 CSP/Refused 记录）** ✓。
- 过程修订两处：①初版含 `frame-ancestors 'none'`——冒烟抓到规范级告警「frame-ancestors 经 meta 投递被忽略」，移出 meta 并注释说明（须由反代层加头）；②ERR_ABORTED 网络事件过滤——切会话时应用层 AbortController 主动中断 SSE 属正常行为，仅 blockedReason/ERR_BLOCKED 类记违规。
- 覆盖注记：所访会话均无已知语言代码围栏（codeBlocks=0），shiki chunk 以页面内动态 import 直载验证 CSP 放行（F-040 按需触发语义由 renderer.lazy.test.ts 单测锁定）；冒烟全程零 POST/PUT/DELETE，sidecar 无状态写入。
- 交付：根 index.html 加 CSP meta（`default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'`）+ 指令依据注释（style-src-attr 'unsafe-inline' 的存在理由：Vue :style 与 Shiki 双主题行内 style 属性，内容经 DOMPurify 白名单终检）。

**B6 批闸**：npm test **78 文件/1511 用例全绿**（对 B5 后 1503：+8——renderer.lazy 3+renderCache 5；ChatView 95 含适配）；npm run build **588ms 主分块 index-D3dn-NsJ.js 466.50 kB（gzip 167.35）**；类型通道=build 内 vue-tsc -b 通过。范围核对：git status 9 文件（index.html/renderer.ts/renderer.lazy.test.ts 新/renderCache.ts 新/renderCache.test.ts 新/ChatView.vue/ChatView.test.ts/StreamingText.vue/StreamingText.test.ts）全部在 B6 清单内。

### §4 收尾对账（2026-08-21）

**43 项终态四分类（ID 集合三方一致校验：台账 43=方案归宿 43=本日志终态表 43）**

| 终态 | 计数 | ID 清单 |
|---|---|---|
| implemented | **39** | B1: F-016/F-018；B2: F-002/F-003/F-004/F-005/F-006/F-010/F-011/F-012/F-013/F-014/F-015/F-017/F-022/F-024/F-025/F-029/F-030；B3: F-007/F-008/F-019/F-020/F-021/F-033/F-034；B4: F-026/F-031/F-032/F-035/F-036/F-037/F-043；B5: F-009/F-023/F-027/F-028；B6: F-040/F-041 |
| resolved-by-external-commit | **1** | F-001（外部提交 c33574b，B1 drift 表完整核验） |
| intentional-close | **3** | F-042/F-044/F-045（有意决策现状确认零改动，B3/B5 记录） |
| blocked-unverifiable | **0** | —（F-030b 因浏览器候选命中转为 implemented，未落入此档） |

- F-030 单终态 implemented + 内部子状态：a=节号校正（B2）/b=CSP meta（B6）/c=死代理删除（B2）。
- 39+1+3+0=43 ✓；P0=0/P1=2/P2=15/P3=26（总数更正 44→43、P3 27→26 见 REPORT.md 附录说明）。
- **程序化校验留痕**（node 脚本，2026-08-21）：台账 `^### (F-\d+)` 枚举 43 条（唯一 43）== 日志 §4 终态表 43 条 ✓；方案引用 ⊇ 台账全集 ✓；方案独有引用=F-038/F-039（方案 §0 自身的「编号不存在」更正记载，非异常）✓；跨类目重复 0 ✓；计数 39/1/3 ✓。
- **commit 链**（6 个非空批次 commit，每批恰一原子提交）：B1 `010011e` / B2 `b577b5e` / B3 `5a77ffe` / B4 `03ce298` / B5 `10b0023` / B6（本提交）。
- **全量终跑**（并入本批）：npm test 78 文件/1511 用例全绿；npm run build 588ms 主分块 466.50 kB（gzip 167.35 kB）；零新依赖（package.json/package-lock 全程零改动）。
