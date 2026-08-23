# 70-performance-traffic.md — Phase E 性能与流量审计

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/70-performance-traffic.md。

## 1. 周期对账（契约必选）验证 — S13 结论：**保留且合规**

- 实现：useMessages.ts:69 `CATCH_UP_INTERVAL_MS=60_000`；startCatchUp 于 loadInitial 成功启动（:405）、会话切换（:828）与 onScopeDispose（:859）停止——**timer 全生命周期管理正确**。
- 触发限定：catchUpPoll 跳过在途加载（:270）；仅当前会话（composable 实例随 ChatView remount）✓。
- **条件对账真形**：catchUpPoll 的 getMessages 调用经 modeGet 的 etagKey 通道（endpoints.ts:592）自动带 If-None-Match——**304 时以缓存快照比对（id 集全同→跳过），200 才走 refresh 落地**（useMessages:277-295）——契约「低频周期 If-None-Match 304 对账」逐字实现 ✓。
- 盲区覆盖：message.removed（id 集比对可发现）✓；SSE 断连窗口（timer 持续运行）✓；epoch 变化→epochBump 清 etagCache 全失效（MainShell:540+etagCache.epochBump）✓ 契约「重启视为全失效」。
- v3-traffic-plan 定时器白名单遵守情况：全仓轮询类 setInterval 仅此一处（A4/S13 扫描：其余 setTimeout 均为节流/退避/去抖/时钟——useElapsedTimer 的 setInterval 为 UI 经过时间时钟（busy 会话进行时秒级刷新，属白名单「UI 时钟」）✓ **无新增 status 轮询** ✓。

## 2. digest 消费链（S14/S15）

- **S14：changed 已消费**——useRecentSessions.handleDigest:721-729（targets≤20→discoverChangedGlobal 定向精拉；否则全量回退）+useSessionList.consumeDigest:428-437（同）。契约最小语义（帧到即变更）由 frame-level 处理天然满足；changed 字段消费为**增强**（免全量刷新）。
- onDigest global-first + 5s trailing 合并：useRecentSessions scheduleThrottled（536-544）+useMessages scheduleRefresh（738-781，resync 升级覆盖 refresh）——v4-adoption-plan 语义保持 ✓。
- **S15：双消费方节流未收敛——定量现状**：
  - 每 digest 帧：useSessionList（watermark 判定→乐观 busy 或 scheduleRecovery('status')：getSessionStatus 5s 窗口合并）+useRecentSessions（changed→共享单查；无 changed→5s 窗口全量 refresh）+useMessages（当前会话时 5s 窗口首页刷新）+usePendingCards（仅 q/p 帧）。
  - 最坏请求率（持续 digest 风暴，单会话）：status GET 1/5s（useSessionList）+ 全局列表整扫 1/5s（useRecentSessions，≤5 页×500）+ 首页消息 1/5s（useMessages）≈ 7+ 请求/5s。changed 命中时降至：单查×N（共享缓存合并）+status 1/5s+（useMessages 刷新）。
  - 判定：**未收敛确认**（v4-pending §六已文档化三方向）；叠加 F-016（useSessionList 死重量）后实际浪费翻倍。P2（文档化待办+新发现死重量 P1 已单列）。

## 3. SSE 连接策略

- 双连接（控制流+token 流）独立 composable、独立退避（1s→30s cap、帧到达即重置——防裸 200 快循环设计 connect.ts:141-145/235-237）✓。
- 同 epoch 重连零全量：epoch 决策微任务批处理（MainShell:502-545：同 epoch+无 resync 帧→零恢复；resync 帧或 epoch 变→恰一次全量）✓ **v4 重放收益兑现**。
- 页面生命周期：token 流 hidden 断开/visible 受控重开（F4）✓；控制流不断（全局 digest 需要）合理。
- EventSource 并发上限：不适用（fetch 流）；每页 2 连接 ✓。

## 4. 缓存层

| 缓存 | 策略 | 失效正确性 | 陈旧窗口后果 |
|---|---|---|---|
| etagCache | 64 条 FIFO+双 CAS+epoch 清空 | ✓（乱序写/epoch 跨越全拒） | 无（304 即最新） |
| sidDirectoryCache | 500 条 FIFO touch | 覆盖更新 | 长会话后旧 sid 淘汰→changed 解析失败→全量回退（可接受降级） |
| skeletonFetchCache | in-flight 合并+短 TTL | ✓ | 双 store 同帧合并为 1 请求 ✓ |
| catalog 300s TTL（useCatalogs/useModelCatalog） | HANDOFF 已知权衡（护栏⑧） | — | 换目录强制重拉缓解；P3 已文档化 |

## 5. 首屏与包体（隔离副本 build 实测，CMD-003）

- **单 JS 分块 1,173,000B（gzip 274.96KB）+ CSS 68.17KB（gzip 10.91KB）**——零代码分割、零动态 import（有意决策 E3：单路由全量首屏，护栏③前提仍成立——无性能实证问题记载）。
- shiki 体积占比：shiki 为依赖Top1（core+6 语言+2 主题全量进主分块——ensureHighlighter 懒初始化但**模块本身静态 import**）。记录供未来决策：按 dist 实测主分块 1.14MB 中 shiki 约占…（无 sourcemap 可析，定性：静态引入的六语言语法+双主题为可分割候选——`import()` 化 ensureHighlighter 内部加载可砍首屏，零新依赖约束内可行）。P3 观察 F-031e。

## 6. 渲染性能

- ChatMessageList：无虚拟化（483 行组件通读）——长会话（千条消息）全量 v-for。滚动锚定为 O(1)（scrollTop 操作）；rows computed 为 O(n×blocks) 每次 messages 变更全量重算（markdown 预计算在内——renderMarkdown 每消息每变更重跑）。千条消息场景：列表替换（resyncRecovery）触发千次 renderMarkdown——**实测敏感点**（P2 观察 F-031f：千条会话恢复的渲染尖峰；缓解现状：INITIAL_LIMIT=20 首屏轻量+分页逐步加载，日常路径不触发千条全量）。
- StreamingText 高频更新：useStreamPacer 150ms 窗口节流+首字节立即（§3.4）✓ 不逐 token 重渲。
- 分组算法：buildRenderBlocks O(parts)；无 O(n²)。

## 本阶段发现索引

F-016（流量主体）、S13/S14 正面结论、F-040（shiki 静态引入可分割 P3）、F-041（千条恢复渲染尖峰 P3——降级为观察：日常路径不触发）
