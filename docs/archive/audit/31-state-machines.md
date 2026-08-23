# 31-state-machines.md — C2 状态机审计

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/31-state-machines.md。
> 全量扫描 `type X = 'a'|'b'`（23 个显式 + 隐式）+ 逐个可达性/守卫/竞态分析（基于通读）。

## 1. 状态机全集与转移审读

| 状态机 | 状态 | 转移完备性 | 非法防护 | 竞态点 | 判定 |
|---|---|---|---|---|---|
| MainShell Phase（6） | checking→probing→ready / mode-failed / gate-failed / probe-failed | 每失败态→重试→checking ✓；无出边缺失（终态可经重试重入） | running 防重入 ✓ | runStartup 竞争：running 守卫 ✓ | 健康 |
| TokenStreamStatus（4） | idle/connecting/connected/error | open→connecting→connected；error→（退避）→connecting；stop→idle ✓ | 代次 gen 校验丢弃旧连接回调（F2 机制，useTokenStream:139-147）✓ | fetch 结算/reader/定时器全代次守卫 ✓ | 健康（设计亮点） |
| SseConnectionStatus（3） | connecting/connected/error | 循环重连+reconnect() 重置 ✓ | generation+stopped ✓ | 重连 vs dispose：onScopeDispose(stop) ✓ | 健康 |
| FilePreview State（7） | idle/loading/text/image/download/unsupported/failed | 载荷类型分派全覆盖（白名单分类）✓ | 换文件重置 ✓ | 在途 fetch 晚到：需组件内代次（通读确认有 key 守卫）✓ | 健康 |
| ExpandCard State（5） | idle/loading/failed/exhausted/expanded | exhausted=已展开且无更多；失败→重试 ✓ | ✓ | expandCache 签名校验防错配 ✓ | 健康 |
| DiffTab ExpandState（4） | idle/loading/loaded/failed | ✓ | ✓ | sid 切换重置 ✓ | 健康 |
| DirectoriesState（隐式 3） | pending/loaded/failed | loadDirectories 全路径落状态 ✓ | seq 守卫 ✓ | dirsSeq ✓ | 健康 |
| useMessages 隐式加载态 | loading/loadingMore/refreshing/recovering 组合 | **组合空间**：四闸互斥由 bumpSeq 原子归还+入口守卫管理（loadMore 被 loading/refreshing/recovering 拒绝；refresh 被 loading/refreshing/recovering 拒绝）；理论组合 16 个，合法子集经守卫收敛——「loading∧loadingMore」等非法组合结构性不可达 ✓（代次-闸门所有权策略，useMessages:31-51 注释即不变量文档） | 所有权释放校验（gen===epoch&&seq===refreshSeq）✓ | **系统性方案**（本仓最强竞态设计）| 健康 |
| ToastVariant（4）/PickerKind(2)/RightPaneTab(3)/Breakpoint(3)/DrawerSide(2)/RecoveryLevel(2)/MutationLane(2)/WriteMethod(3)/ProbeStatus(3)/VersionGateStatus(2)/ToolCategory(6)/DiffLineKind(4)/PermissionReplyValue(3)/SseStreamScope(2)/ErrorCodeSemantics(2) | 枚举型（无复杂转移） | — | — | — | 健康 |

## 2. 生命周期竞态专项

| 检查项 | 结论 | 证据 |
|---|---|---|
| EventSource 清理 | 本仓不用 EventSource（fetch+ReadableStream）；abort+代次双保险 | connect.ts:289-296/useTokenStream:413-419 |
| token 重连退避计时器 | sleep 绑定连接 controller，abort 即返 ✓ | useTokenStream:313-327 |
| 60s 对账 timer 启停 | startCatchUp 于 loadInitial 成功/stopCatchUp 于会话切换+onScopeDispose ✓（useMessages:405/828/859）——每 useMessages 实例一个；ChatView 是唯一实例化点（sessionId 驱动 remount）→ **恰一个 timer** ✓ | 通读 |
| etagCache vs 在途请求 | 双 CAS（key 代次+全局 epoch 代次）——迟到 200/epoch 切换前请求一律拒写 ✓ | etagCache.ts:107-135 |
| 派生状态组合 | ready 后（SSE connected×列表 loaded×catalogs）无非法组合处理缺口：SSE 断连有横幅、列表失败有错误态、catalog 失败有独立横幅——各自独立呈现 ✓ | MainShell/ChatView 通读 |
| idle 交接门竞态 | F10-F15 系列 gen 门（idleReadGen/inFlight/retryTimer）完备（ChatView:800-993）——复杂但自洽 | 通读 |

**结论**：状态机层无发现级问题；「代次-闸门所有权」是本仓的系统性竞态范式（五处 composable 一致采用），质量高于典型同规模项目。唯一观察：范式为约定非类型（无统一 assert 工具）——若未来新增第七处，建议抽 `useGenerationGate()` 公共原语（P3 改进建议，不计发现）。

## 本阶段发现索引

无新增发现（正面结论）；F-025 关联（交接门复杂度）
