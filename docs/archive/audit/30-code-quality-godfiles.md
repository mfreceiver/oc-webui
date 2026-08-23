# 30-code-quality-godfiles.md — C1 上帝文件深审（通读制）

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/30-code-quality-godfiles.md。
> 通读范围：方案所列 17 文件全部完成（endpoints/MainShell/ChatView/useMessages/useRecentSessions/useTokenStream/ChatComposer/client/protocol/health/renderer/useSessionList/ChatMessageList/ContextTab/LinkedProjectsSection/RecentSessionsSection/FilePreview；FilePreview 以头部+状态机+安全注释通读，其余全文）。

## 1. >400 行文件职责清单与内聚评分

| 文件 | 行数 | 关注点清单（起止行证据） | 关注点数 | 评分/判读 |
|---|---|---|---|---|
| endpoints.ts | 1589 | ①协商层 detectApiMode/selectWire/v4Feature/sessionPostActions（96-228）②GET 通道+ETag CAS（230-375）③读端点实现（377-661）④归一化/校验 helpers（663-1023）⑤写通道+写端点（1024-1298）⑥q/p 聚合（1299-1463）⑦file 通路+URL 安全（1465-1589）| 7 | **上帝文件确认**。域边界清晰（注释分节良好），但协商层被全部端点依赖（§1.2 蓝图见下） |
| MainShell.vue | 1554 | ①启动链+Phase 状态机（73-82/1056-1129）②ReadyShell 编排（94-1053）：③SSE 帧分发+epoch 决策（496-587）④会话选择/骨架兜底（336-473）⑤q/p 卡片动作三组（215-313）⑥归档/删除树流（634-714）⑦重命名流（716-755）⑧新建会话（757-791）⑨三栏布局/抽屉/toast/对话框 render（793-1052）| 9 | **上帝组件确认**（redesign 已把它从 HomeView 瘦身一轮，但仍是 9 关注点） |
| ChatView.vue | 1236 | ①草稿暂存（1-31）②agent/model 选择回填（140-309）③useMessages/useTokenStream 接线（209-256）④file 链接点击委托（316-336）⑤expand 缓存管线（338-417）⑥rows 分组+markdown 预计算（509-573）⑦contextUsage/limit 解析（575-635）⑧发送/abort（674-787）⑨session_idle→权威交接门（789-993）⑩StatusSlot/composer 接线（1036-1070）| 10 | 上帝组件；其中 ⑨（205 行交接门）与 ⑦（60 行）为可提取纯逻辑 |
| useMessages.ts | 886 | ①分页/加载（368-455）②刷新/直通刷新（456-564）③full 展开替换（566-629）④resync 冷启动恢复（631-731）⑤节流调度+因果补偿（733-814）⑥60s 对账（248-299）⑦digest/resync 入口+会话重置（816-855）| 7 | 高但注释极详；⑤ 为最复杂关注点（因果 gen 判定——测试覆盖见 F 阶段） |
| useRecentSessions.ts | 793 | ①v4 全局翻页循环（270-359）②落地分组/RECENT/旗标（361-431）③刷新/加载更多（433-504）④派生视图（506-533）⑤定向精拉 upsert（546-662）⑥digest 消费（673-731）⑦子活动提升（748-770）| 7 | 与 useSessionList 高度同构（见 §3） |
| useSessionList.ts | 557 | ①v4 目录列表+客户端过滤（177-214）②load 编排（216-245）③directories 状态（247-269）④节流恢复（288-308）⑤changed 精拉（317-392）⑥digest 消费+watermark/乐观 busy（402-512） | 6 | **产物零消费**（MainShell 只用 directories/directoriesState——F-016） |
| ChatComposer.vue | 700 | ①受控输入/发送（60-74）②Stop 确认流（77-104）③agent/model 弹出层键盘协议（107-400+）④textarea 自增高/快捷键 | 4 | 良好（弹出层键盘协议占大半，自洽） |
| useTokenStream.ts | 488 | ①连接生命周期/代次（104-158/329-470）②帧处理 switch（203-310）③resync 分档（272-303）④可见性/会话切换（440-470） | 4 | 良好 |
| renderer.ts | 473 | ①shiki 懒加载（56-82）②四层安全（84-452）③渲染入口（454-473） | 3 | 良好（安全文件本应单一职责集中） |
| protocol.ts | 612 | 常量+类型单一事实源 | 2 | 良好（残留命名见 C5） |
| ChatMessageList.vue | 483 | ①共享模型导出（1-91）②两个 provide 上下文（93-145）③滚动锚定/自动分页（146-400+） | 3 | 良好 |
| ContextTab.vue | 498 | ①tokens 权威化合并（T3）②会话卡渲染 ③usage 环 | 3 | 良好 |
| LinkedProjectsSection.vue | 500 | 项目行/展开/取消关联/对话框入口 | 3 | 良好 |
| RecentSessionsSection.vue | 465 | 列表+子会话展开懒加载 | 3 | 良好 |
| FilePreview.vue | 406 | 七态状态机+白名单分类 | 2 | 良好 |
| client.ts | 290 | fetch 封装/错误解析/重试 | 3 | 良好（apiRequest/apiGet/withRetry 三死导出见 C4） |
| health.ts | 364 | health/门闩/探测 | 3 | 良好 |

## 2. endpoints.ts 拆分蓝图（建议不实施）

按域拆七文件：`api/negotiate.ts`（ModeInfo/detectApiMode/selectWire/v4Feature/sessionPostActions/getCachedMode——被全部端点依赖，先拆最稳）；`api/transport.ts`（bareFetch/modeGet/modeWrite/etag CAS 接线）；`api/sessions.ts`（列表/单查/status/children）；`api/messages.ts`（列表/full/expand）；`api/writes.ts`（create/prompt/abort/rename/archive/delete/q&p reply）；`api/qp.ts`（聚合读）；`api/files.ts`（file 通路+URL 安全）。迁移顺序：transport→negotiate→各域（每步全量测试跟随——endpoints.test.ts 按 describe 分块可平移）。风险点：MALFORMED_RESPONSE_CODE/malformed 为全域共享（随 transport）；modeGet 的双 CAS 语义是隐式跨域不变量（迁移时须整块移动勿拆）。

## 3. MainShell 提取方案（exp-2 线索采纳+修正）

- `useStartupChain()`：Phase 状态机+runStartup（1056-1129 + 73-82）——纯逻辑可测。
- `useSessionSelection()`：selected/selectedSkeleton 两级匹配+skeletonFallback 兜底+parentTitle（133-473）。
- `useCardActions(cards)`：q/p 三动作+pendingActions/actionErrors/staleNotice（180-313）。
- `useSessionTreeActions()`：requestSessionAction/confirmSessionAction/subtree 收集（634-714）。
- 必须留在壳层：ReadyShell 编排（composable 创建顺序=清理顺序语义）、SSE handleSseFrame 分发（依赖 list/recent/msgView 三者引用）、三栏布局 render。
- 对话框协调（confirmation/renameTarget/toast）可并 useDialogCoordinator 但收益中等（三组状态各自独立，无交叉耦合）。

## 4. useSessionList vs useRecentSessions 双列表定量对照（F-016 主体）

| 维度 | useSessionList | useRecentSessions | 重叠判定 |
|---|---|---|---|
| 全局列表拉取 | loadV4Sessions（parent=none+cursor+5 页上限+客户端目录过滤） | runGlobalLoop（parent=none+cursor+5 页上限+收藏域过滤） | **同构 ~85%**（差异仅过滤目标：单目录 vs 收藏集） |
| status 拉取 | refreshStatuses（getSessionStatus） | fetchStatus（getSessionStatus） | **完全重复**（同端点同数据，两实例各拉一次） |
| digest 消费 | consumeDigest（watermark+乐观 busy+changed 精拉+deleted 移除） | handleDigest（status 写入+changed 精拉+deleted 移除） | **同构 ~70%**（watermark 仅此家有；其余平行实现） |
| changed 精拉 | discoverChanged（经 skeletonFetchCache） | discoverChangedGlobal（同） | 共享缓存合并请求 ✓ 但双份调度逻辑 |
| resync 恢复 | scheduleRecovery('full')→loadDirectories+load | onResync→scheduleThrottled→refresh | 平行实现 |
| **产物消费** | **仅 directories/directoriesState 被 MainShell 使用**（sessions/statuses/truncated/search/directory/selectDirectory 零消费） | sessions/fullMerged/statuses/partial/projectGroups/activityByKey/degraded/precise/hasMore/groupsByKey 全部被 LeftPane/ChatView 消费 | **useSessionList 的会话半身为死重量** |

**代价定量**（启动/每次 resync 全量恢复）：全局列表扫描 ×2（各 ≤5 页×500 条）、getSessionStatus ×2、每 digest 的 status 窗口 ×2（useSessionList.scheduleRecovery('status')+useRecentSessions 内嵌于 refresh）；changed 精拉经缓存合并为 ×1 ✓。

**处置建议**（合并/退役路径）：短期——useSessionList 剥离会话半身，退化为 `useDirectories()`（~80 行：directories+directoriesState+loadDirectories+失败态），删除其余 ~470 行与全部重复流量；watermark/乐观 busy 若未来需要目录视图再回收。中期——v4-pending §六「双消费方节流收敛」顺势消解为单消费方。**F-016 定级 P1**（关键路径结构性债务+双倍流量；其中「双消费方节流」部分为 v4-pending 已文档化待办，「sessions 产物零消费」部分为新发现）。

## 本阶段发现索引

F-016（主体）、F-025（新：ChatView 交接门/limit 解析可提取——P3 结构观察并入本报告不单列台账）
