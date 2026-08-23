# 24-errors-failclosed.md — B5 错误处理与 fail-closed + B6 协商层与启动链

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/24-errors-failclosed.md。

## 1. 错误码 → 处理路径 → 用户文案 三列对照

| 错误码 | 前端处理路径 | errorCopy 文案 | 判定 |
|---|---|---|---|
| version_required / version_incompatible | 启动链 versionGateFromApiError→gate-failed；ERROR_CODE_SEMANTICS fail-closed | 「版本不兼容，请检查 sidecar 版本」 | 符合（可操作：启动页附原因+重检） |
| unsupported_version | probeApiMode 构造中文 message（endpoints.ts:219）；mode-failed | message 直显（不经 errorCopy——healthError 拼接） | 符合（「需 ≥4.0 且 globalSessions 就绪」可操作） |
| transform_busy / sse_token_subscriber_limit | ERROR_CODE_SEMANTICS retryable；withRetry 尊重 Retry-After（见 §2） | 「服务繁忙，请稍后重试（建议 N 秒后）」 | 符合 |
| network_error | 各 catch→横幅/toast | 「网络不可达，请检查 tailnet 连接」 | 符合（tailscale 语境） |
| upstream_unavailable | 通用 | 「上游服务暂不可用」 | 符合 |
| thin_route_not_found / malformed_response / invalid_response | probeEndpoints→fail（探测）；其余通用 | 「服务响应异常」 | **S6=偏差**（F-009，P2）：thin_route_not_found 语义=「sidecar 过旧/路由不存在」（health.ts:337 自译「sidecar 版本过旧」），与「响应异常」错位——同一 code 在两处文案互相矛盾，误导排障方向 |
| method_not_applicable / provider_upstream_malformed / provider_projection_limit | v4 provider 三码 | 固定 zh-CN 三条 | 符合 |
| **以下无专属映射（落「发生未知错误：String(error)」兜底——用户看到 `Error: <code> (HTTP <N>)` 裸串）** | | | |
| session_not_found | 404→remove/单查隔离（useSessionList:387/useRecentSessions 注释）——**行为正确** | 裸串 | **P2 偏差 F-023**：行为层处理正确但文案层裸 code（若经 toast 展示） |
| auxiliary_unavailable（503+Retry-After:30） | useRecentSessions 三分支正确消费（降级页/cursor 清理）；其余路径通用 catch | 裸串 | F-023（同上；Retry-After:30 与 withRetry 的 30s cap 恰好一致但该码不在 retryable 集——按契约它是列表路由专属降级码，专用分支已覆盖，通用层无需重试 ✓） |
| invalid_cursor | useRecentSessions 指数退避 ✓ 行为正确 | 裸串 | F-023 |
| directory_retired_in_v4 / tokens_stream_retired_in_v4 / invalid_version_selector | 客户端不发 directory/不用 tokens=1——**不可达防御** | 裸串 | 不适用（不可达） |
| upstream_http_N / response_too_large / request_too_large / directory 族 / expand 族五码 / directory_not_allowed / invalid_file_path | 通用 catch | 裸串或局部拼 message | F-023（无文案映射的契约码合计 14 个） |

**结论**：错误**行为**层（fail-closed/重试/移除/降级）全面正确；错误**文案**层存在系统性缺口（F-023，P2：14 个契约错误码无专属文案，兜底裸串中英混杂「发生未知错误：Error: code (HTTP N)」）。

## 2. withRetry 重试语义（client.ts:177-203）

- 重试条件：code∈retryable **且** 携带 Retry-After——其余（含 5xx 无 Retry-After）直接抛 ✓ 保守正确。
- 退避：`min(retryAfterSeconds, 30)`——与契约 503 族 Retry-After:30 完全对齐（cap 即 30）✓；transform_busy Retry-After:2 ✓。
- 上限 3 次；AbortSignal 贯穿（sleepSeconds 可中止）✓。
- 消费方：需 grep 核实——`withRetry` 生产调用方 = **零**（grep 仅 client.test.ts）。**P3 观察 F-024：withRetry 是第二个零生产调用的导出**（与 apiRequest/apiGet 同族死导出；实际重试散布在各 composable 的专用退避——useTokenStream 503 分支/useRecentSessions cursor 退避——语义各自正确但通道未复用）。

## 3. 协商失败链（B6-2/3）

启动链状态机（MainShell.vue:1077-1129）：checking→[detectApiMode 失败]→mode-failed｜[getHealth 失败]→gate-failed｜[gate fail]→gate-failed｜[probe fail]→probe-failed｜→ready。

- 完备性：6 态全覆盖（PHASE_LABELS）；每失败态有重试按钮回 runStartup（running 防重入）✓；ready 前零 SSE/列表请求（ReadyShell v-if 门控）✓。**无卡死中间态**：所有 await 均有 catch 归宿（try/finally 包全链）。
- 恢复指引文案：「请确认网络与 serve mount 配置后重试」+ versionGate.reason（中文具体原因：如「客户端 wire 版本 4 高于 sidecar 接受上限 3」）——**可操作**✓。
- 缺口：mode-failed 态未展示 unsupported_version 的 fields.available（诊断信息部分丢弃——P3 观察）。

## 4. S6 定性（thin_route_not_found）

见 §1 表——**偏差（F-009，P2）**：errorCopy.ts:4-8 将其归入 MALFORMED_RESPONSE_CODES 语义组（「服务响应异常」），而 health.ts:331-338 同 code 译「sidecar 版本过旧」。修法：errorCopy 单列「sidecar 版本过旧或路由不存在」。

## 5. SSE 断连/token 流错误展示

- 控制流断连：sseDisconnected→中栏横幅「连接已断开，正在重连…」（MainShell:877-883）✓；重连成功即隐。
- token 流：streamReconnecting→StatusSlot Connecting 档；lastError 经 LeftPane tokenDiagnostics 诊断可见 ✓。
- 恢复正确性：resync→全量恢复链（list/recent/turnEdges/msgView，MainShell:514-519）+epoch 变化 epochBump（在途条件请求作废）✓ 契约「重启/epoch 变化视为全失效」。

## 6. B6 协商层深审

1. **detectApiMode 缓存语义**（endpoints.ts:128-148）：成功缓存 modePromise+cachedMode；失败 `modePromise=undefined`（不缓存可重试）✓ 与注释一致。模块级缓存的中途升级窗口（升级后 sidecar 版本变化需整页重载）——**有意决策**（HANDOFF 遗留待办，护栏⑦）：前提仍成立（单用户部署，升级窗口极小）→ P3 已文档化现状确认。
2. **启动链顺序**（见 §3）——探测顺序 mode→health→probe 与 mvp-plan 一致；每步失败短路 ✓。
3. **checkVersionGate 边界值**（health.ts:190-258）：min≤max 校验；`compareVersions(client,min)<0` fail / `>max` fail——**闭区间**语义正确（client==min/max 均 pass）；整数词法校验拒绝字符串数字（「wire 契约为整数」）✓；sidecar.ok!==true fail ✓。边界值表：4∈[3,4] pass✓；4∈[4,4] pass✓；5∈[3,4] fail（消息「高于上限」）✓。**无边界缺陷**。
4. **probeEndpoints 降级行为**（health.ts:315-354）：fail=仅 404+thin_route_not_found（5 端点在 4.x 恒存在——探测实为历史防御）；warn（其他 4xx/5xx/网络）→ ready 态可关闭告警条（MainShell:891-917）——**降级可见**✓。哪些功能静默缺失：无（warn 不停用功能）。

## 本阶段发现索引

F-009（S6 文案错位）、F-023（新：14 契约错误码无文案映射）、F-024（新：withRetry 零生产调用）；护栏⑦现状确认（P3 已文档化）
