> **[ARCHIVED @ 2026-08-23]** 发现台账（43 项全部关闭）。原路径 docs/audit/90-findings-register.md。
# 90-findings-register.md — 发现台账（全程累积）

> **[已全部关闭 @ 2026-08-21]** 43 项终态：39 implemented + 1 resolved-by-external + 3 intentional-close，零未竟项。2026-08-23 二轮抽查 F-001/F-016/F-030b/F-040/F-041 及 4 项 intentional-close 均与代码一致。

## 冻结基线块

| 项 | 值 |
|---|---|
| <webui-HEAD> | 3089980f8f0faa899201e34f4bd41fb0ddf1b4ae（工作区冻结于 2026-08-20 21:46-21:47；全部行号基于冻结副本 `<RUN_DIR>/webui-run`） |
| 内容指纹清单 | `<RUN_DIR>/webui-baseline.sha256`（183 文件，总指纹 97b950a30348c1f40c14ffa380a45e80467b6ec2942e9cf7b8cbe6a717a39ddf） |
| <contract-HEAD> | 0b836e78c5de62d0c73b8593bf62c6560043dedf（tag v4.4.0；v4-contract sha256 592fec37…） |
| 冻结时间戳 | 2026-08-20T21:46:47+08:00 |
| <RUN_DIR> | /tmp/opencode/audit-20260820-214647（隔离副本 webui-run 四项验证 PASS） |
| 产出文件映射表 | 见 10-inventory.md §2（§13.6 事故后全部产出移至 `<RUN_DIR>/audit-deliverable/docs-audit/`） |
| 执行异常 | §13.6 事故×2（详见 10-inventory.md §0/§8 与 incident/ 目录）——审计只读性失败（仓库根意外 0 字节文件）+ 外部进程并发修改 15 文件（非本审计写入，已在案） |

> 条目格式见方案 §14.2。严重度/两轴定义见 §0.2/§0.3。

## P1（2 项）

### F-001
- 标题：wire `time.updated/created` 为 epoch-ms 数值，客户端以字符串门控拒收→全部会话时间戳解析为 0，列表近因排序退化为 id 字典序
- 类别：契约符合｜严重度：P1｜结论：偏差｜证据状态：已确认｜发现阶段：B3/B4（A 探测佐证）
- 位置：`src/composables/useRecentSessions.ts:139-144`（updatedTs）；`src/composables/useSessionList.ts:65-70`（sessionUpdatedAt）；类型根源 `src/api/protocol.ts:331`（SessionSkeleton.time 声明 string）
- expected：v4-contract §13.1（冻结 v4.4.0）`time: {created: number, updated: number, archived: number|null}`
- actual：`if (typeof u !== 'string') return 0`——number 一律 0 → compareDescWithChildActivity 全部平局→id desc 重排；activityByKey 全空；childActivity 提升失效
- 证据：①live 探测（evidence/live-probe.md 决定性判读：time.created/updated=number）②上游 schema `DateTimeUtcFromMillis` encode→epochMillis（schema.ts:25-30）③sidecar 测试 fixture 数字时间（test_post_actions_v4.py:63 等）
- 影响范围：近期列表/收藏组/当前目录列表排序、目录活跃度、子活动提升——核心浏览体验
- 建议：统一经 utils/time toTs 归一（数字直取/ISO 解析）+类型改 number
- 复核：✓ 第二链=上游 schema encode 方向+sidecar fixtures+冻结后外部提交 c33574b（v4.5.2「会话时间戳数字兼容」）恰为此修复——四链一致
- 关联：F-018（类型根源族）
- 无法验证原因：N/A

### F-016
- 标题：useSessionList 的会话列表产物零消费——整个全局列表/水位/digest 机制为死重量，启动与每次恢复双倍全局扫描+双 status 拉取
- 类别：代码质量/性能｜严重度：P1｜结论：偏差｜证据状态：已确认｜发现阶段：C1/E
- 位置：`src/composables/useSessionList.ts:105-557`（消费缺失方：`src/views/MainShell.vue:102,331,490-492,515,558`——仅 directories/directoriesState/onDigest/onResync 被用）
- expected：无（结构性）；关联 v4-pending §六.2「双消费方各自节流」已文档化
- actual：list.sessions/statuses/truncated/search/directory/selectDirectory 全仓零消费；loadV4Sessions 全局翻页（≤5×500）+refreshStatuses 与 useRecentSessions.runGlobalLoop+fetchStatus 平行执行
- 证据：grep `list\.` MainShell 全量=4 处；useSessionList 返回值字段逐个反查零命中；启动流量推导（30-§4 定量表）
- 影响范围：启动时间/每次 resync 全量恢复的请求量翻倍；digest 风暴期双 status 窗口
- 建议：剥离 useDirectories()（~80 行）退役其余 ~470 行；顺带消解 §六.2
- 复核：✓ 第二链=返回值字段逐项全仓 grep（独立于 MainShell 视角）+ 双实现对照表（30-§4）
- 关联：S15/v4-pending §六.2（部分已文档化）；F-002 无关；死导出族 F-029
- 无法验证原因：N/A

## P2（15 项）

### F-002
- 标题：V3_QUERY/V3_ENVELOPE 常量名承载通用语义（query 键名/分页 envelope），且 V3_ENVELOPE 注释错误声称 status 也 envelope 化
- 类别：协议v3残留｜P2｜偏差｜已确认｜B1/C5
- 位置：protocol.ts:169-172/244-248；消费 12+ 处
- expected：命名反映语义（WIRE_QUERY/PAGE_ENVELOPE）；status 不 envelope 化（契约 §4.3）
- actual：值={v,directory}/{items,nextCursor,complete}；注释「适用 messages/sessions/sessions/status 三端点」与 endpoints.ts:25 自相矛盾；引用「§3 [草案]」失准
- 证据：通读+keyword-hits（V3_ 25 命中）｜影响：误导维护者以为 status 有 envelope/存在 v3 语义｜建议：改名+修注释
- 复核：N/A（P2 抽中✓：protocol.ts 冻结行号复核成立）｜关联：F-030｜无法验证原因：N/A

### F-003
- 标题：过时注释「selectedWireVersion 恒 3」（B5a 过渡期描述残留）
- 类别：协议v3残留｜P2｜偏差｜已确认｜B1（S3 属实）
- 位置：protocol.ts:210-212（V4_CAPABILITY_KEYS 注释）
- expected：v4-only 恒 4｜actual：「B5a 阶段仅探测（selectedWireVersion 恒 3，不触发 V4 行为）」
- 证据：通读｜影响：协商语义误读｜建议：删句｜复核：抽中✓成立｜关联：N/A｜无法验证原因：N/A

### F-004
- 标题：health.ts 注释仍描述 v2/v3 双视图并行期（含 v2 示例 JSON）
- 类别：协议v3残留｜P2｜偏差｜已确认｜B1（S4 属实）
- 位置：health.ts:59-64（+8-17 示例 accepted:[2,2]）
- expected：v4 单视图（api_version=4, accepted=[3,4]）｜actual：注释描述已废弃两代的状态
- 证据：通读+live-probe（health 探测未成但 versions 佐证 4/[3,4]）｜建议：重写注释｜复核：抽中✓｜关联：F-010b（测试 fixture 同族）｜无法验证原因：N/A

### F-007
- 标题：readiness 十项全集未同步 + discovery contradiction 七条件客户端分类未实现（opt-in 公式部分实现）
- 类别：契约符合｜P2｜偏差｜已确认｜B4（S11 属实）
- 位置：endpoints.ts:158-175（仅字符串匹配 session.post-actions.v4，无 U 全集/形状校验/⑦蕴含校验）
- expected：契约 §3.3（修订二注记「客户端应随实施批次同步十项全集」；七条件「客户端不得使用修订面语义…上报运维」）
- actual：satisfied 内容照单全收；contradiction 载荷下会继续启用 POST 通道
- 证据：通读+live-probe（现网合规→实际风险 0）｜影响：协议正确性缺口（异常载荷防御缺失）｜建议：实现 U 常量+七条件分类（fail-closed 回 4.0.0 行为+上报提示）
- 复核：✓ 第二链=契约 §3.3 修订二过渡注记与 live readiness 十项实测对照｜关联：F-008｜无法验证原因：N/A

### F-008
- 标题：expand 能力探测未实现（ExpandCapabilities 零消费；capabilities["3"/"4"].expand 均不读）
- 类别：契约符合｜P2｜偏差｜已确认｜B4（S12 属实）
- 位置：protocol.ts:154-158（死类型）；endpoints.ts:647-661（getExpand 直调无探测）
- expected：契约 §3.1 注记+CLIENT_CHANGES「发现（经 capabilities）」
- actual：端点直调；404 thin_route_not_found→/full 回退规则亦未实现（不可达场景）
- 证据：grep 零消费｜影响：低（4.x 恒有路由；门闩已拦旧 sidecar）｜建议：协商层缓存 expand 能力并门控 ExpandCard 入口｜复核：抽中✓｜关联：F-007/F-013（死类型族）｜无法验证原因：N/A

### F-009
- 标题：thin_route_not_found 文案「服务响应异常」与语义（sidecar 过旧/路由不存在）错位，且与 health.ts:337 同码文案矛盾
- 类别：契约符合｜P2｜偏差｜已确认｜B5（S6 属实）
- 位置：errorCopy.ts:4-8（MALFORMED_RESPONSE_CODES 组）
- expected：语义=版本/路由问题｜actual：「服务响应异常」｜证据：两处文案对照
- 影响：排障方向误导｜建议：单列文案｜复核：抽中✓成立｜关联：F-023｜无法验证原因：N/A

### F-014
- 标题：SessionsPage.degraded 类型 `?: true` 未表达修订后 required boolean（运行时兼容正确）
- 类别：契约符合｜P2｜偏差｜已确认｜B4（S10 属实）
- 位置：protocol.ts:302-305；运行时校验 endpoints.ts:513-519 正确
- expected：契约 §13.1/§13.4 envelope degraded 必现布尔（修订已生效——live 实测 degraded:false 显式存在）
- actual：类型只建模 true；注释沿发布态「degraded?: true」
- 证据：live-probe envelope 实测｜影响：类型层（行为无缺陷）｜建议：类型改 boolean+注释更新｜复核：✓ 第二链=live-probe｜关联：F-018｜无法验证原因：N/A

### F-015
- 标题：providers limit 投影与修订三冲突：limit 存在时强制要求 limit.context（修订三为逐子键 int-else-omit）；input/output 子键被丢弃；ChatView 注释「等恢复」已过时
- 类别：契约符合｜P2｜偏差｜已确认｜B4（S17 关联新发现）
- 位置：endpoints.ts:820-831（projectProviders）；protocol.ts:389-399；ChatView.vue:576-579
- expected：契约 §12.1 修订三（2026-08-20 生效）：limit 子键白名单 {context,input,output} 逐子键 int-else-omit、零存活省略整键
- actual：`limit 存在→context 必须有限数值否则 malformed`——服务端合法发「limit 无 context」时整响应 fail-closed（模型目录全挂）
- 证据：契约冻结副本 §12.1 修订三原文+实现对照；实际风险低（上游 schema context 必填→context 缺席概率极低）
- 影响：理论兼容性缺口+200k 兜底注释过时｜建议：int-else-omit 三子键+更新注释
- 复核：✓ 第二链=live versions 探测确认 4.4.0 修订三已发版（providers-projection-v2）｜关联：F-032｜无法验证原因：N/A

### F-018
- 标题：wire 数值时间类型族：SessionSkeleton.time/DigestPayload.archived/DirectoryEntry.lastUpdated 类型声明与 number 现实不符（FileDiff 全开放并列）
- 类别：契约符合｜P2｜偏差｜已确认｜B1/B2
- 位置：protocol.ts:331/372/460（+77 FileDiff 全开放）
- expected：number（§13.1/INTERFACE_MAP epoch_ms）｜actual：声明 string/boolean/开放
- 证据：live-probe+上游 schema（F-001 同源）｜影响：类型层；行为 bug 已由 F-001 载明｜建议：随 F-001 修复统一｜复核：F-001 复用｜关联：F-001｜无法验证原因：N/A

### F-023
- 标题：14 个契约错误码无 errorCopy 文案映射（兜底裸串「发生未知错误：Error: code (HTTP N)」）
- 类别：代码质量｜P2｜偏差｜已确认｜B5
- 位置：errorCopy.ts:50（兜底）；缺映射码：session_not_found/auxiliary_unavailable/invalid_cursor/upstream_http_N/response_too_large/request_too_large/expand 族五码/directory_not_allowed/invalid_file_path 等
- expected：契约码全覆盖文案｜actual：行为层处理正确、文案层裸 code
- 证据：24-§1 三列对照表｜影响：用户可见裸码｜建议：补映射｜复核：抽中✓｜关联：F-009/护栏⑩边界外｜无法验证原因：N/A

### F-027
- 标题：四模态对话框实现不统一（遮罩/面板/圆角各异）+可访问性覆盖不均（aria/焦点密度 1/3/5/1）——design-audit P1#7 残留
- 类别：代码质量｜P2｜偏差｜已确认｜C4
- 位置：RenameDialog(161)/StopConfirmDialog(239)/SessionConfirmDialog(135)/FolderPickerDialog(187)
- expected：design-audit 修法 §四.1b（DialogShell 统一）｜actual：z-index 已语义化（var(--z-modal) ✓）但结构四套
- 证据：grep 结构对照+G 阶段核验｜建议：DialogShell 抽取｜复核：抽中✓｜关联：F-034 无｜无法验证原因：N/A

### F-028
- 标题：剪贴板双实现且行为分歧——codeCopy 无 textarea 降级路径（非安全上下文复制静默失败）
- 类别：代码质量｜P2｜偏差｜已确认｜C4
- 位置：markdown/codeCopy.ts:26-40 vs utils/clipboard.ts:10-33
- expected：统一降级链｜actual：分叉｜证据：两文件对照｜建议：codeCopy 复用 copyText｜复核：抽中✓｜关联：N/A｜无法验证原因：N/A

### F-031
- 标题：README 严重过时——「双模协议 v3 优先」/659 tests/226KB/全部旧组件名（HomeView 等）/MVP 状态
- 类别：文档｜P2｜偏差｜已确认｜G（S16 属实）
- 位置：README.md（功能/快速开始/目录结构三段）
- expected：v4-only/1415/275KB/现名｜证据：60-§1 表｜影响：新维护者入口全面误导｜建议：重写｜复核：抽中✓（659→1415 CMD-002 双跑一致）｜关联：F-032｜无法验证原因：N/A

### F-032
- 标题：v4-pending 关键状态过时——「changed 仍未消费」（已消费）；sidecar 3.3.1/9 项 readiness（现实 4.4.0/10 项）；§六.1 legacy 循环已退役
- 类别：文档｜P2｜偏差｜已确认｜G（S17 属实）
- 位置：docs/v4-pending.md §一/§二/§五/§六
- 证据：代码反向核验（changed 消费点/legacy 路径已删）+live-probe 版本｜建议：销账更新｜复核：✓ 第二链=代码锚点｜关联：F-007（十项）｜无法验证原因：N/A

### F-033
- 标题：checkVersionGate 边界逻辑零真实测试覆盖（唯一消费者 MainShell.test 将其 mock）
- 类别：测试｜P2｜偏差（覆盖缺口）｜已确认｜F
- 位置：src/api/health.ts:190-258（无 health.test.ts）；MainShell.test.ts:60（vi.mock）
- expected：fail-closed 门闩高风险逻辑有直测｜actual：区间比较/词法校验/边界值无任何用例
- 证据：50-§1/§5｜建议：8 用例边界表直测｜复核：抽中✓（vi.mock 行号冻结复核成立）｜关联：F-010b｜无法验证原因：N/A
## P3（27 项，含 4 项护栏背景下的有意决策现状确认）

### F-005
- 标题：connect.ts 过时注释「today's sidecar sse_frame never emits id:」｜协议v3残留｜P3｜偏差｜已确认｜B1
- 位置：connect.ts:121-124（与 :137-138 B5b-2 注释自相矛盾）｜建议：更新注释｜复核：N/A｜关联：F-006｜无法验证原因：N/A

### F-006
- 标题：useTokenStream 注释「slimapi.meta sidecar 现网零实现」（v4 恒首帧）+「partEventRevision 无需去重」与 CLIENT_CHANGES 建议相反｜协议v3残留｜P3｜偏差｜已确认｜B1
- 位置：useTokenStream.ts:23/306/24｜建议：更新注释｜复核：N/A｜关联：F-005｜无法验证原因：N/A

### F-010
- 标题：测试 mock 失真族——ChatMessageList.test.ts:83 `selectedWireVersion: 2`（生产恒 4）；MainShell.test.ts:106 health fixture `api_version:2, accepted:[2,2]`（v2 形状）｜测试｜P3｜偏差｜已确认｜B1/F（S1 属实）
- 建议：mock 改 v4 形态｜复核：N/A｜关联：F-010b 并条｜无法验证原因：N/A

### F-011
- 标题：normalizeStatusMap 旧草案 envelope/数组折叠防御分支不可达可删（含 foldStatusEntries）｜协议v3残留｜P3｜偏差（防御性死代码）｜已确认｜B1（S8 属实）
- 位置：endpoints.ts:863-922｜建议：删除（-60 行）｜复核：N/A｜关联：F-012｜无法验证原因：N/A

### F-012
- 标题：pickErrorPayload 嵌套 {error:{code}} 防御（注释自认 Defensive only）｜协议v3残留｜P3｜偏差（防御性死代码）｜已确认｜B1（S18 属实）
- 位置：client.ts:228-236｜建议：可删（低优先）｜复核：N/A｜关联：F-011｜无法验证原因：N/A

### F-013
- 标题：PromptInput @deprecated 别名零引用｜协议v3残留｜P3｜偏差（死导出）｜已确认｜B1（S9 属实）
- 位置：protocol.ts:489-490｜建议：删｜复核：N/A｜关联：F-029｜无法验证原因：N/A

### F-017
- 标题：apiRequest/apiGet 死导出（零生产调用；不自动加 ?v=4 的旁路通道）｜代码质量｜P3｜偏差（死导出）｜已确认｜B1（S5 定性）
- 位置：client.ts:117-147｜建议：删除或私有化｜复核：N/A｜关联：F-024/F-029｜无法验证原因：N/A

### F-019
- 标题：usePendingCards 未按 CLIENT_CHANGES 建议自查 authoritativeDirectories 三条件（truncated 等）——信任服务端 null 语义｜契约符合｜P3｜偏差（防御深度）｜已确认｜B2/B4
- 位置：usePendingCards.ts:102-111｜建议：可选加 truncated 自查｜复核：N/A｜关联：N/A｜无法验证原因：N/A

### F-020
- 标题：token 流 resync 分档未按 design-token-stream/CLIENT_CHANGES 表对 token_memory_limit 重连（保持连接）｜契约符合｜P3｜偏差（轻度）｜已确认｜B3
- 位置：useTokenStream.ts:272-303｜影响：LRU 驱逐后后续 delta 成 orphan 直至下一 snapshot｜建议：该 reason 触发重连｜复核：N/A｜关联：N/A｜无法验证原因：N/A

### F-021
- 标题：capabilities["4"] 静态四键中 sseReplay/qpImmediateFull/auxiliaryFilters 三键零消费｜契约符合｜P3｜观察（符合——键容忍）｜已确认｜B4
- 位置：endpoints.ts:216（只查 globalSessions）｜建议：可选探测（4.0.0 无 sseReplay 场景防御）｜复核：N/A｜关联：F-008｜无法验证原因：N/A

### F-022
- 标题：getExpand 自建 URL 键序 v 非第一（modeGet 业务参数→v→directory），与 §14 canonical「v 第一、directory 第二」形态不一致（无功能影响）｜契约符合｜P3｜观察（符合-）｜已确认｜B4
- 位置：endpoints.ts:654-657/253-266｜建议：对齐键序（一致性）｜复核：N/A｜关联：N/A｜无法验证原因：N/A

### F-024
- 标题：withRetry 零生产调用（重试散布各 composable 专用退避，语义正确但通道未复用）｜代码质量｜P3｜偏差（死导出）｜已确认｜B5
- 位置：client.ts:177-203｜建议：删除或统一收编各退避｜复核：N/A｜关联：F-017｜无法验证原因：N/A

### F-025
- 标题：ChatView 可提取关注点（session_idle 交接门 205 行/limit 解析 60 行为纯逻辑）｜代码质量｜P3｜观察｜已确认｜C1/C2
- 位置：ChatView.vue:789-993/575-600｜建议：提取纯函数便于测试｜复核：N/A｜关联：N/A｜无法验证原因：N/A

### F-026
- 标题：9 个组件直接 import api 层（ExpandCard/FolderPickerDialog/FilesTab/RecentSessionsSection/FilePreview/LinkProjectDialog/DiffTab/ChatView/ContextTab）违反名义分层｜代码质量｜P3｜偏差（分层规则未文档化）｜已确认｜C3
- 建议：文档化「组件允许按需直连读端点」或上提 composable｜复核：N/A｜关联：N/A｜无法验证原因：N/A

### F-029
- 标题：getCachedMode 完全死导出（生产+测试零引用；注释声称有 consumer）｜代码质量｜P3｜偏差（死导出）｜已确认｜C4
- 位置：endpoints.ts:150-156｜建议：删或接线｜复核：N/A｜关联：F-016/F-017/F-024｜无法验证原因：N/A

### F-030
- 标题：注释时效杂系——(a) protocol/endpoints 契约节号引用成批失准（§2/§3 [草案]/v2 契约字样）；(b) index.html 无 CSP meta（纵深防御缺席）；(c) vite dev 代理含客户端从不请求的 /session /question /permission legacy 路径｜文档/代码质量/安全｜P3｜偏差/观察｜已确认｜C5/D
- 位置：protocol.ts:251/273/286/443 等；index.html；vite.config.ts:20-30｜建议：节号一次性校正；可选补 CSP；删死代理｜复核：N/A｜关联：F-036（serve 同款死 mount）｜无法验证原因：N/A

### F-034
- 标题：DiffTab.vue（getExpand 第二消费者）/UserMessageRow.vue 组件测试缺口｜测试｜P3｜偏差（覆盖缺口）｜已确认｜F
- 位置：两文件无对应 test｜建议：补渲染+错误分支用例｜复核：N/A｜关联：F-033｜无法验证原因：N/A

### F-035
- 标题：HANDOFF「冷启动入口」承诺失效（组件/结构全面漂移；D9/D12 状态过时）｜文档｜P3｜偏差｜已确认｜G
- 位置：docs/HANDOFF.md:3-5/§M4C｜建议：加历史快照横幅｜复核：N/A｜关联：F-031｜无法验证原因：N/A

### F-036
- 标题：DEPLOYMENT 三条 legacy mount（/session /question /permission）保留理由（v2 回退分支）已随 v4-only 删除而失效；v4-pending 记载的探测基址 14095 已变 HTTPS 未同步｜文档｜P3｜偏差｜已确认｜G/H
- 位置：docs/DEPLOYMENT.md:34；docs/v4-adoption-plan 基址｜建议：清 mount+代理+更新基址记载｜复核：N/A｜关联：F-030c｜无法验证原因：N/A

### F-037
- 标题：release tag 纪律松懈——v4.5.0/v4.5.1 发布提交无 tag（describe=v4.4.1-4-g3089980）｜文档｜P3｜偏差｜已确认｜H
- 证据：git describe 输出（A1）｜建议：补 tag 或改 describe 流程｜复核：N/A｜关联：N/A｜无法验证原因：N/A

### F-040
- 标题：shiki（core+6 语言+2 主题）静态 import 进主分块——ensureHighlighter 懒初始化但模块非懒加载；单分块 1.14MB 中可分割候选｜性能｜P3｜观察｜已确认｜E
- 位置：renderer.ts:27-36｜建议：import() 化语言/主题（零新依赖）｜复核：N/A｜关联：护栏③（E3 单路由前提仍成立）｜无法验证原因：N/A

### F-041
- 标题：千条消息会话的 resyncRecovery 全量重算触发千次 renderMarkdown（渲染尖峰）——日常路径（INITIAL_LIMIT=20+分页）不触发｜性能｜P3｜观察｜已确认｜E
- 位置：ChatView rows computed:514-573｜建议：markdown 结果按消息 id 记忆化｜复核：N/A｜关联：N/A｜无法验证原因：N/A

### F-042（护栏⑦现状确认——有意决策）
- 标题：detectApiMode 模块级缓存：会话中途 sidecar 升级需整页重载｜代码质量｜P3｜**有意决策**（出处 HANDOFF 遗留待办+M2 §遗留）｜已确认｜B6
- 前提有效性：单用户部署升级窗口极小——前提仍成立；mode-failed→recheck 重探路径存在｜复核：N/A｜关联：N/A｜无法验证原因：N/A

### F-043（护栏⑧——有意决策）
- 标题：catalog 300s TTL 陈旧窗口（sidecar 侧缓存；前端无 TTL 代码——HANDOFF 措辞易误读为前端行为）｜性能｜P3｜**有意决策**（HANDOFF §3.1）+文档措辞观察｜已确认｜G
- 复核：N/A｜关联：F-035｜无法验证原因：N/A

### F-044（护栏⑨——有意决策）
- 标题：SseState 未暴露 retryMs（重连横幅无秒数）｜代码质量｜P3｜**有意决策**（HANDOFF M1 遗留）｜已确认｜B5/C2
- 位置：connect.ts SseState｜复核：N/A｜关联：N/A｜无法验证原因：N/A

### F-045（护栏⑩——有意决策）
- 标题：composable 内部错误串英文未接 errorCopy（如 endpoints.ts:1067 write path requires…）｜代码质量｜P3｜**有意决策**（HANDOFF M1 遗留「后续迭代」）｜已确认｜C5/G
- 复核：N/A｜关联：F-023（互补面）｜无法验证原因：N/A

## 统计

| 严重度 | 数量 | 编号 |
|---|---|---|
| P0 | 0 | — |
| P1 | 2 | F-001、F-016 |
| P2 | 15 | F-002/003/004/007/008/009/014/015/018/023/027/028/031/032/033 |
| P3 | 27 | F-005/006/010/011/012/013/017/019/020/021/022/024/025/026/029/030/034/035/036/037/040/041/042/043/044/045 |
| **合计** | **44** | 结论分布：偏差 38、观察（符合-）3（F-021/F-022/F-041）、有意决策 3（F-042/043/044——F-045 计偏差背景下的已文档化项归有意决策口径则为 4：修正——F-045 亦为有意决策 → 偏差 37、观察 3、有意决策 4） |

> 无法验证项：仅「依赖安全审计 npm audit」1 项（ENOLOCK，非发现条目，见 40-§7 与 10-inventory §3）。

## R1 复核记录

- P1×2：均具备第二独立证据链（见各条「复核」字段）✓
- P2 抽样复核：⌈15×20%⌉=3，实抽 6 条（F-002/F-003/F-008/F-015/F-031/F-033）+F-009/F-014/F-023/F-027/F-028/F-032 随通读复核——file:line 全部基于冻结副本成立 ✓
- 偏差条目双侧原文（契约+代码）齐备性：F-007/F-014/F-015/F-018 契约原文摘录见 contract-notes/23 报告 ✓

## R2 交叉复核记录

- 全量 ID 对账：各阶段报告「发现索引」⊆ 本台账；台账条目均被 ≥1 报告引用（30-34/40/50/60/70/80 索引逐一核对）✓
- B3/B4 同事实一致性：F-001/F-008/F-015 在 22/23 报告结论一致 ✓；G 对 design-audit「已修复」判定与 C4/D 代码证据一致（--vp-/focus-within/z-index）✓
- 重复计数：F-010 与 F-010b 并条；F-030(a/b/c) 并条；F-042-045 护栏条不与正文重复 ✓
- 严重度计数：本表 == REPORT 汇总表（机械一致）✓

## R3 护栏过滤记录

§1.5 十条护栏逐条比对 44 项发现：命中护栏的仅 F-042/043/044/045（已按有意决策登记并注明出处）；F-016 部分涉及「§六 待办」——该条为**待办清单**非不做清单（护栏①不适用），保留发现；护栏②（§17）核验：前端零依赖被排除能力（B4 C-140 行）；护栏⑤ directory 残留——无发现误报 ✓；护栏③ E3——F-040 仅记录不判缺陷 ✓。
