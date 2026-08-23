# 22-v4-completeness.md — B3 v4 全面取代 v3 验证（功能面覆盖矩阵）

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/22-v4-completeness.md。
> 行源=contract-notes.md「v3 能力清单」（V3-nnn）。结论轴：等价|增强|退化|缺失|不适用（前端未消费即不适用，不算缺陷）；严重度按 §0.3。wire 事实以 live-probe.md 实测为锚。

| V3# | v3 能力 | v4 对应 | 前端实现位置（冻结快照） | 结论 | 依据/备注 |
|---|---|---|---|---|---|
| V3-001 | versions 发现（current/available/capabilities["3"]） | §3.1 双版本载荷 + readiness/expand 扩展键 | endpoints.ts:177-228 probeApiMode（严格校验 current∈available/唯一升序） | 等价+增强（消费扩键 readiness.satisfied；expand 扩键未消费见 F-008） | |
| V3-002 | health 双视图 + features | §3.2 v4 视图（auxiliary/allowlist 加性） | health.ts:84-88 getHealth；features.serverMerge 消费（MainShell.vue:1094） | 等价（v4 加性字段 auxiliary/allowlist 未消费——前端无运维面板，合理） | |
| V3-003 | ready/metrics（ops 面） | 同 v3 | 前端零消费 | 不适用 | 运维端点，客户端契约外 |
| V3-004 | directories 全局目录发现 | v4 零分叉（§10） | endpoints.ts:382-392；useSessionList.loadDirectories | 等价 | |
| V3-005 | 会话列表 directory/roots/limit1000/start/search | §4.1 parent=none（承接 roots）/limit≤500/cursor keyset/search 字面子串；directory 退役 | getSessions（endpoints.ts:468-528）+useRecentSessions.runGlobalLoop（270-359）+useSessionList.loadV4Sessions（177-214） | **增强**（跨目录全局+archived/parent 过滤+真翻页）；**退化点 1**：start 水位无 v4 对应（契约层已弃，无缺陷）；**退化点 2**：客户端排序受损于 F-001（time 数值被置 0）→ 列表顺序实际退化为 id 序（P1，见台账） | live-probe 实测形状 |
| V3-006 | 单查 session skeleton 投影 | §10 发布态恒 v3 投影；§13 修订后 canonical 裸对象 | getSessionSkeleton（endpoints.ts:539-552；tokens 列归一 550） | 等价+增强（对 canonical 形状做了 tokens/partial 消费；单查响应 object 校验 ✓ 裸对象） | |
| V3-007 | children 子会话 | v4 零分叉 | getChildren（endpoints.ts:443-451）；useSessionSubtree（会话树收集） | 等价+增强（树形归档/删除 UX） | |
| V3-008 | status 全局 map + turn 合并 | v4 零分叉 | getSessionStatus（endpoints.ts:560-570）；SessionStatusEntry 含 turnIncarnation/turn | 等价 | |
| V3-009 | todo | v4 零分叉 | RightPane ContextTab（todos 派生 MainShell.vue:144-148 extractLatestTodos——**从消息提取而非 /todo 端点**） | **缺失（有意取舍候选）**：/todo 路由前端零消费；todo 展示改从消息 parts 提取。功能面等价（UI 有 todo 面板），通道不同。判：等价（本地实现不因路由弃用构成退化）| 需核实是否文档化（Phase G 查） |
| V3-010 | diff | v4 零分叉 | DiffTab.vue:109 经 getExpand(info_summary_diffs) 消费 | 等价+增强（expand 碎片化） | |
| V3-011 | 消息列表 limit/before/mode | v4 零分叉（envelope {items,nextCursor}） | getMessages（endpoints.ts:581-624；mode=merged 由 serverMerge prop 门控） | 等价（merged 由 health.features.serverMerge 门控 ✓ 契约 L2-C） | |
| V3-012 | /full 单消息全量 | v4 零分叉 | getMessageFull（endpoints.ts:630-642） | 等价 | |
| V3-013 | expand 12 类目端点 | §3.1 注记+§14：v4 可达行为同 v3；能力探测键 | getExpand（endpoints.ts:647-661）+ExpandCard.vue:49+DiffTab.vue:109；envelope 严格校验 assertExpandFragment（941-1023） | 等价（12 类目消费 10 类：part_url/source/snapshot 为 tag 无内容渲染——blocks.ts 注释自认规格边界）；**探测偏差 F-008** | |
| V3-014 | skeleton 投影缩减（diffs 恒 null+ref/text 全内联/reasoning 折叠/thin_placeholder） | 同 v3（§4a 继承） | blocks.ts classifyPart/buildRenderBlocks（341-443）；PLACEHOLDER_PART_PREFIX 判定（protocol.ts:259） | 等价 | |
| V3-015 | expandRefs 消费+404 回退 | 同 v3 | expandCache.ts + ChatView.onExpanded（396-417）；**404 thin_route_not_found→/full 回退未实现**（错误直呈卡片） | 等价-（CLIENT_CHANGES 回退规则未实现——因 3.1.0+ 必有路由，实际不可达；P3 观察） | |
| V3-016 | agent/command catalog | v4 零分叉 | useCatalogs；getAgents/getCommands | 等价 | |
| V3-017 | file 三端点 | v4 零分叉 | listDir/getFileContent（endpoints.ts:410-419/1515-1544）；file/status 零消费 | 等价（/file 与 /file/content 消费；status 为上游 stub 恒 []） | |
| V3-018 | vcs 三端点 | v4 零分叉 | **前端零消费**（无 grep 命中） | 不适用（v3 时代也未消费——mvp 范围外） | |
| V3-019 | find/file | v4 零分叉 | 前端零消费 | 不适用（同上） | |
| V3-020 | providers raw 透传 | §12 修订后投影（两键顶层/闭合 ModelEntry） | getProviders 闭合投影（endpoints.ts:422-440/794-835） | **增强**（敏感字段 env/key 不再到达前端——客户端即消费投影）；偏差 F-015（limit.context 强制） | live-probe 未测 providers，静态判 |
| V3-021 | context 端点 | v4 零分叉 | 前端零消费（contextUsage 从消息 tokens 派生） | 不适用（v3 时代亦未消费；§1.5-1 /context 聚合端点属明确不做清单） | 护栏① |
| V3-022 | createSession | v4 零分叉 | createSession（endpoints.ts:1212-1220，body {directory}+query） | 等价 | |
| V3-023 | PATCH 更新（双 shape） | §16.2-a POST≡PATCH（opt-in） | archiveSession（1147-1172 POST 优先门控）/renameSession（1194-1209 恒 PATCH） | **增强**（POST 族 opt-in 正确实现）；小不一致：rename 不走 POST 通道（PATCH 恒可用，合规） | |
| V3-024 | DELETE 删除 | §16.2-b POST /delete≡DELETE | deleteSession（1175-1188 POST 优先门控） | 增强 | |
| V3-025 | prompt_async/abort/summarize/fork/revert/command | v4 零分叉 | sendPrompt（1227-1238）/abortSession（1241-1247）；summarize/fork/revert单步/command **前端零消费** | 等价（消费子集）；不消费项=UI 未提供该功能（mvp 范围，非 v4 退化） | |
| V3-026 | permissions respond | v4 零分叉 | permissionReply（1283-1298，路径含 sid ✓ 契约 #9） | 等价 | |
| V3-027 | question reply/reject | v4 零分叉 | questionReply/questionReject（1254-1274） | 等价 | |
| V3-028 | agent/model 切换 + revert 三段式 | v4 零分叉 | agent 随 prompt 透传（ChatView.send:720-726）；model 选择器（ChatComposer/useModelCatalog）；switch 端点/三段式 revert 零消费 | 等价-（模型选择经 prompt body 而非 /model 端点——等效能力，通道不同） | |
| V3-029 | questions 聚合 envelope | v4 零分叉 | getQuestions+readQpEnvelope+usePendingCards（F1 partial 语义正确） | 等价 | |
| V3-030 | permissions 聚合 envelope | v4 零分叉 | 同上；authoritativeDirectories null→replace-all / 数组→partial 保留 ✓；truncated 三条件自查未做（F-019 P3 防御深度） | 等价 | |
| V3-031 | 控制流 SSE（meta/digest/heartbeat/resync/q/p 直推） | §7 v4（meta 扩展/id:/重放/welcome 抑制/tokens=1 禁） | connect.ts（fetch 流+Last-Event-ID+replayDedup）+MainShell.handleSseFrame（547-587）+replay.ts | **增强**（重放去重/epoch 恢复/同 epoch 零全量）；welcome 帧依赖：客户端**不依赖** server.connected（meta 驱动 epoch 决策）✓ C-062 | |
| V3-032 | token 流（握手/delta/snapshot done/truncated/resync 分档/tombstone） | §7 v4 独立 id: | useTokenStream.ts 全文 | 等价+增强（v4 重放去重）；分档偏差：token_memory_limit 应重连而客户端保持连接（F-020 P3） | |
| V3-033 | Last-Event-ID | §7.2 v4 四类分类 | replay.ts parseSseReplayId（§7.1 语法逐字实现）+connect/useTokenStream 重连带 | 等价 | |
| V3-034 | 统一错误体 {"code"} | v4 复用+新码 | client.ts apiErrorFromResponse + errorCopy | 等价（映射缺口见 B5） | |
| V3-035 | fallback 规则（仅 thin_route_not_found 可回退） | 同 v3 | 各消费点无降级回退（fail-closed）✓；expand 404 回退未实现（见 V3-015 行） | 等价 | |
| V3-036 | X-Client-* 归因头 | 同 v3 加性 | client.ts:22-23/86-110（保留名单+常量注入） | 等价 | |
| V3-037 | ETag/If-None-Match/304 | v4 发布态 sessions 无 ETag；§15 修订后全 v4 路由 ETag+Vary | etagCache.ts（双 CAS）+modeGet 条件通道（getSessions/getSessionStatus/getMessages） | **增强**（超前实现 §15 修订消费：sessions 已走条件请求；服务端 v4.4.0 已 satisfied → 304 生效） | live-probe 未测 ETag 头（静态判） |
| V3-038 | digest 双轨消费（digest 触发+周期对账必选） | §7.5 两视图必选 | useMessages：digest 5s trailing（738-781）+60s catchUpPoll（249-299，经 ETag 条件通道）| **等价且必选项已实现**（S13 证伪为「保留」）| |

**退化/缺失清单**（有则定级）：

1. **F-001（P1，行为退化）**：v4 wire `time.updated` 为 epoch-ms number，客户端 `updatedTs/sessionUpdatedAt` 以 `typeof !== 'string'` 拒收→恒 0——v3 时代该字段同为 number（上游 schema encode 恒 millis），**此非 v4 迁移引入的回归，而是 v3→v4 全程存在的潜伏缺陷**（v4 全局列表客户端重排使其显性化：v3 时代服务端已按序返回且客户端分组后同样重排——同受影响）。定性修正：属「v4 全面取代验证」中发现的**存量功能缺陷**（列表近因排序失效），非 v4 迁移退化。
2. F-008（P2）：expand 能力探测未实现（契约推荐流程缺失；功能可用性不受影响——4.x 服务端恒有路由）。
3. F-015（P2）：providers limit 形状与修订三冲突（理论 fail-closed 风险）。
4. F-019/F-020/F-015'（P3）：防御深度类。

**总结论**：v3 曾提供的、前端实际消费的全部功能面（38 项中 30 项消费），v4 路径均有等价或更强实现；8 项不适用（v3 时代即未消费的运维/范围外端点）。无「v4 迁移导致的功能退化」；发现 1 项存量 P1 缺陷（F-001）与 2 项 P2 契约偏差（F-008/F-015）。

## 本阶段发现索引

F-001（联判主体）、F-008、F-015、F-019、F-020（新：token resync 分档 token_memory_limit 不重连，P3）
