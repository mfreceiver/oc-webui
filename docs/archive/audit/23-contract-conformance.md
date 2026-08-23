# 23-contract-conformance.md — B4 契约符合性矩阵（逐节）

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/23-contract-conformance.md。
> 依据权威：v4-contract@v4.4.0 冻结副本（sha256 592fec37…）。编号 C-nnn 见 evidence/contract-notes.md（含原文摘录）。结论五值：符合/偏差/有意决策/不适用/无法验证；证据状态两值。服务端实施状态以 live-probe.md 实测为锚（readiness 十项全 satisfied → 全部修订面已生效）。

## §0-§2 版本原则与 selector（C-001~C-010）

| ID | 要点 | 实现 | 结论 | 证据状态 |
|---|---|---|---|---|
| C-001 | 无 v/非法→400（sidecar 职责） | 前端不重复实现；versions 豁免端点裸调（endpoints.ts:178） | 符合 | 已确认 |
| C-002 | 客户端不自动回退 v3 | CLIENT_SUPPORTED_WIRE=[4]（protocol.ts:208）；无任何回退分支（B1 全路径核验） | 符合 | 已确认 |
| C-003 | v3 退役属 sidecar owner | 前端仅确认无 v3 依赖（B1 宣言） | 符合 | 已确认 |
| C-010 | selector 状态表 | 请求恒 v=4；versions 非 GET 不发 | 符合 | 已确认 |

## §3.1/§3.2 发现端点（C-020~C-025）

| ID | 要点 | 实现 | 结论 |
|---|---|---|---|
| C-020 | capabilities["4"] 静态四键 | probeApiMode 只消费 globalSessions（endpoints.ts:216）；其余三键未消费（sseReplay/qpImmediateFull/auxiliaryFilters）| 符合（键容忍；「广告≠必消费」——客户端未预依赖未广告能力。P3 观察 F-021：三键零消费，若遇 4.0.0 无 sseReplay 的服务端，重放语义静默退化——实际 4.0.0 已含 B3b） |
| C-021 | expand 探测读 capabilities["3"].expand | **零探测**（ExpandCapabilities 类型无消费方；getExpand 直调） | **偏差**（F-008，P2）——契约注记「客户端探测 expand 可用性应读 capabilities["3"].expand」；修订后 capabilities["4"].expand 亦未读。功能影响：无（4.x 恒有路由）；契约流程影响：未按推荐探测，旧 sidecar（<3.1.0，理论上被协商门闩拦截——4.0+ 恒有）不可达场景零 |
| C-022 | readiness/expand 扩键 | readiness.satisfied 消费（sessionPostActionsEnabled）；expand 键未消费 | 偏差（并入 F-008） |
| C-023 | 消费方忽略未知字段 | VersionCapabilities 索引签名容忍 ✓ | 符合 |
| C-025 | health v4 视图双 4 + auxiliary/allowlist | getHealth 消费 server.api_version/accepted（checkVersionGate）；auxiliary/allowlist 未消费 | 符合（加性字段不消费合法） |

## §3.3 readiness 门禁（C-030~C-036）

| ID | 要点 | 实现 | 结论 |
|---|---|---|---|
| C-030 | U=十项全集；required 恒全集 | **客户端不持有 U 全集**——只字符串匹配单个 ID（endpoints.ts:159 SESSION_POST_ACTIONS_V4） | **偏差**（F-007，P2）：契约修订二过渡注记明示「客户端应随实施批次同步十项全集」；现状：无法识别「未知 ID∉U」的服务端载荷异常 |
| C-031 | per-feature 门控；ready 仅聚合 | sessionPostActionsEnabled 按 ID 查 satisfied ✓（不依赖 ready） | 符合（对该 feature） |
| C-032 | optIn(F)=localFlag&&4∈available&&F∈satisfied | localFlag 隐含恒真（v4-only 客户端）+ 协商保证 4∈available + satisfied 查询 ✓ | 符合（语义等价；localFlag 无显式开关——v4-only 产品决策，判有意决策·出处 v4-only-plan「[4] 无 v3 通道」） |
| C-033 | discovery contradiction 七条件客户端分类 | **未实现**——无载荷形状/一致性校验；contradiction 载荷下会继续按 satisfied 内容启用修订面 | **偏差**（F-007，P2）：契约将「不得使用修订面语义+上报运维」义务赋予消费 readiness 的客户端；现状服务端合规（live-probe 十项/蕴含满足），实际风险=0，协议正确性缺口成立 |
| C-034 | 客户端同步十项 | 同 C-030 | 偏差（F-007） |
| C-035 | post-actions⇒boundary 蕴含 | 未校验 | 偏差（并入 F-007——七条件之⑦） |
| C-036 | expand 键双向不变量 | 未消费 expand 键 | 偏差（并入 F-008） |

## §4 全局会话列表（C-040~C-047）

| ID | 要点 | 实现 | 结论 |
|---|---|---|---|
| C-040 | 参数矩阵 | getSessions：parent omit 默认✓/cursor✓/search trim 透传✓/archived✓/limit clamp 1..500 默认 500（endpoints.ts:465-490）；**绝不携带 directory/roots/start**（469-473 注释+构造零写入） | 符合 |
| C-041 | envelope {items,nextCursor,complete,degraded?} | 校验 nextCursor 显式 string\|null/complete 布尔/degraded 出现须布尔（501-519） | 符合（对发布态与修订态均兼容） |
| C-042 | 降级矩阵 503+Retry-After:30/Class A degraded | useRecentSessions ③ 三分支（294-328）：503 带 cursor→清 cursor 取降级页+degradedAny；invalid_cursor→丢 cursor 重拉+指数退避≤3→单页兜底；Class A degraded 透出 UI 旗标（degraded/partial/precise 判据 ① 冻结语义全实现） | **符合且为亮点**（72 格矩阵中客户端可遇分支全覆盖） |
| C-043 | degraded 语义（过滤永不降级） | precise=complete&&!degraded 才精确判定（useRecentSessions:396） | 符合 |
| C-044 | invalid_cursor 400 优先于 503 | ApiError code 分支（非 HTTP 状态）✓ | 符合 |
| C-045 | v4 sessions ETag（§15 修订后生效） | getSessions etagKey 条件通道（491-526）——**已消费**（服务端 v4.4.0 已生效） | 符合（超前对齐修订） |
| C-046 | cursor 指纹失配→400→重开首屏 | R9 重试策略（useRecentSessions:304-328） | 符合 |
| C-047 | SessionSkeletonV4 投影 | tokens 五列解析/project 透传/partial·degraded 透传 ✓；**time 数值类型拒收 bug（F-001 P1）** | 偏差（F-001/F-018） |

## §5 directory（C-050/C-051）

| ID | 要点 | 实现 | 结论 |
|---|---|---|---|
| C-050 | 全局列表 directory 四形态 400；其余路由 query 单值 | 全局列表零 directory（C-040 行）；其余端点经 modeGet `?directory=`（endpoints.ts:255-257）/modeWrite（1072）——单值 query ✓；头从不发送（B1） | 符合 |
| C-051 | 三条 POST directory ≡ 等效目标 | modePost 带 directory query（1063-1094 通用通道） | 符合 |

## §7 SSE（C-060~C-070）

| ID | 要点 | 实现 | 结论 |
|---|---|---|---|
| C-060 | id: 语法 g:/t: 前缀+单调 | replay.ts parseSseReplayId（§7.1 逐字：g 恰 3 段/t rsplit sid 可含冒号/16hex/十进制/超精度 fail-safe）+admit 严格单调 | 符合（含 MAX_SAFE_SEQ 护栏——超出契约要求的防御） |
| C-061 | meta 字段序+capabilities 恒一键 | meta 仅消费 epoch（observeMetaEpoch；seqBase/capabilities 容忍不依赖——replay.ts 注释自述「不做强制校验」） | 符合（加性字段消费下限合法） |
| C-062 | v4 无 welcome 帧；首帧恒 meta | 客户端不依赖 server.connected：epoch 决策由 meta 驱动（MainShell:570-573）；connected 处理保留为 v3 兼容死路径（无害） | 符合 |
| C-063 | tokens=1 已 400 | 全仓零出现 | 符合 |
| C-064 | Last-Event-ID 四类分类短路 | 连接层带 Last-Event-ID 头（connect.ts:222-224/useTokenStream:339-341）；分类在服务端；客户端按 resync 帧回退（reason 无关全量恢复——protocol.ts:224 注释明示）+重放去重 | 符合（客户端职责：去重+恢复，均实现） |
| C-065 | resync 四 reason 值域 | V4_RESYNC_REASONS 常量冻结；消费端 reason 无关全量恢复（未知值容忍 ✓ 加性兼容） | 符合 |
| C-066 | digest status 恒字符串/lastError sticky | isAuthoritativeStatus 精确 'busy'/'idle'（useSessionList:398-400）；lastError busy+显式 null 清除语义（useSessionList:463-469/useRecentSessions:708-712） | 符合 |
| C-067 | changed:[sid] 可忽略字段 | **已消费**（定向精拉，useRecentSessions:721-729/useSessionList:428-437）——优于「可忽略」下限 | 符合+增强（S14 结论：已消费） |
| C-068 | 周期对账两视图必选 | useMessages catchUpPoll 60s（经 ETag 条件通道；epoch 变化 epochBump 全失效重拉 ✓ MainShell:538-541） | 符合（S13 结论：保留） |
| C-069 | tombstone 重放照常消耗 seq | replayDedup 按 seq 去重（message.removed 带 id 参与）+useTokenStream.message.removed 清 live | 符合 |
| C-070 | q/p properties 原样透传 | usePendingCards.onEvent 直投（normalizeQuestion/Permission 最小集校验，失败回退重拉） | 符合 |

## §8 错误族（C-080~C-082）

| ID | 要点 | 实现 | 结论 |
|---|---|---|---|
| C-080 | v4 新码五项 | invalid_cursor/auxiliary_unavailable 消费（useRecentSessions）；directoryRetired 常量定义未遇（全局列表不发 directory——不可达，防御存在）；422 经通用 !ok 抛 ApiError | 符合 |
| C-081 | 修订三码 | V4_PROVIDER_COPY 文案三码 ✓（errorCopy.ts:10-14） | 符合（文案语义见 B5） |
| C-082 | 优先级链 | 服务端职责；客户端无重复实现 | 符合 |

## §10/§12/§13/§14/§15/§16/§17

| ID | 要点 | 实现 | 结论 |
|---|---|---|---|
| C-090/091 | 51→54 路由；单查 canonical | 前端消费子集；单查按裸对象校验（§13 已生效态） | 符合 |
| C-100~C-106 | providers 投影形状/排序/限额/错误三带/ETag | 闭合投影+错误 sanitize（getProviders 429-438 剥离 message/fields——**契合 §12.5 错误体纪律**）；**偏差 F-015**：limit.context 强制存在 vs 修订三 int-else-omit；input/output 子键丢弃（加性无碍）；排序不依赖（服务端已排）；ETag：providers 未走 etagKey 条件通道（P3 观察——§12.6 允许 If-None-Match，未消费=放弃收益非违约） | 偏差（F-015，P2）+P3 观察 |
| C-110~C-113 | §13 canonical/真值表/公式/join | tokens 三态✓/partial 透传✓/裸单查✓/envelope degraded 运行时兼容✓（类型滞后 F-014）；§13.2a 整响应失败=服务端 503→ApiError 通用处理✓ | 符合（F-014 类型层偏差） |
| C-120/C-121 | expand 12 类目/href canonical | 12 类目枚举✓（protocol.ts:55-67 与契约表序一致）；href 由服务端产（客户端只透传 directory 追加？——**实际客户端自建 href？否**：getExpand 自建路径 `${messagesPath}/expand/...`（endpoints.ts:654）+modeGet 追加 directory——**不消费 wire href**（ExpandRef.href 字段被忽略）。判定：等价实现（契约 href canonical 约束的是服务端下发形态；客户端自建 URL 键序 v 第一 directory 第二与 §14 canonical 形态巧合一致——modeGet query 数组序：业务参数→v→directory，v 非第一。**P3 观察 F-022**：自建 URL 键序 v≠第一，与 §14「v 第一、directory 第二」canonical 形态不一致（服务端对键序不敏感——URLSearchParams 解析无序，无功能影响） | 符合+P3 观察 |
| C-125 | Vary/ETag 全 v4 路由 | 浏览器 fetch 自管缓存头；客户端未显式依赖 Vary；sessions/messages/status 条件请求已实现 | 符合 |
| C-130/C-131 | POST 等效族/405 | sessionPostActionsEnabled 门控 ✓（opt-in 公式对齐，除 contradiction 校验）；POST /session≡PATCH body {time:{archived}} 透传✓；/delete≡DELETE 无 body✓；/archive 便捷路由**不使用**（客户端自控时间戳——合规选择）；405 method_not_applicable 过渡态：ApiError 通用呈现（门控已 satisfied，不可达） | 符合 |
| C-140 | §17 non-goals | **前端未依赖任何被排除能力**（逐项 grep：effectiveStatus/subagentList/Turn 资源/exact merged/preview fragment/cascade 编排/cross-session search 均零消费）；前端本地实现（子会话树 UI=cascade？**否**——useSessionSubtree 只是客户端遍历 children 端点逐个 PATCH/DELETE，非依赖服务端编排 ✓；删除流 confirmSessionAction 的失败回退逐个删=客户端编排，合法） | 符合 |

## 符合率统计

| 节 | 条目 | 符合 | 偏差 | 有意决策 | 不适用 | 无法验证 |
|---|---|---|---|---|---|---|
| §0-§2 | 4 | 4 | 0 | 0 | 0 | 0 |
| §3.1/3.2 | 5 | 3 | 1（F-008 并计） | 0 | 1（auxiliary 字段不消费合法→并入符合口径） | 0 |
| §3.3 | 7 | 2 | 4（F-007 系） | 1（C-032 localFlag） | 0 | 0 |
| §4 | 8 | 7 | 1（F-001/F-018） | 0 | 0 | 0 |
| §5 | 2 | 2 | 0 | 0 | 0 | 0 |
| §7 | 11 | 11 | 0 | 0 | 0 | 0 |
| §8 | 3 | 3 | 0 | 0 | 0 | 0 |
| §10-§17 | 15 | 12 | 2（F-014/F-015） | 0 | 1（providers ETag 未消费→P3 观察计符合口径外） | 0 |
| **合计** | **55** | **44（80.0%）** | **8** | **1** | **2** | **0** |

偏差项按严重度：P1×1（F-001）；P2×5（F-007 系计 1 组、F-008、F-014、F-015、F-002 归 C1/B1 不重计）；P3×2（F-021/F-022 观察）。

## 本阶段发现索引

F-001、F-007、F-008、F-014、F-015、F-018（关联）、F-021（新：静态能力三键零消费）、F-022（新：expand 自建 URL 键序与 §14 canonical 不一致——P3）
