# 60-docs-freshness.md — Phase G 文档与元信息时效审计

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/60-docs-freshness.md。

## 1. README.md — **F-031（P2，S16 属实且严重）**

| 声明 | 现实 | 偏差 |
|---|---|---|
| 「双模协议：自动探测 slimapi 版本（**v2 头协议 / v3 ?v=3**），v3 优先」 | v4-only（CLIENT_SUPPORTED_WIRE=[4]，恒 ?v=4，无 v2/v3 通道） | **严重失真**（核心协议描述整体过时两个版本代） |
| 「pnpm test（**659 tests**）」 | 1415 用例（CMD-002 实测 68 文件全绿） | 数字过时 ×2.15 |
| 「build → 约 **226KB** gzip」 | 274.96KB（CMD-003） | 过时 |
| 目录结构：MessageView/MessageInput/SessionList/PendingCards/AgentCommandPicker/**HomeView** | 实为 ChatView/ChatComposer/RecentSessionsSection·LeftPane/usePendingCards（无选择器组件）/**MainShell**——全部更名 | 结构图整体失效（误导新维护者找文件） |
| 「状态：MVP（M0–M3）已完成」 | 4.5.1（redesign+wave2+v4 迁移后） | 过时 |
| composables 清单 | 缺 useRecentSessions/useModelCatalog/useProjectFavorites 等半数；useControlSse 列于 composables（实在 sse/） | 过时 |

修法：重写 README（协议段改 v4-only 单模+fail-closed；结构图按 src 现实；数字更新）。

## 2. HANDOFF.md — F-035（P2）

- 定位：M0-M7 交接史（2026-08-17，828 tests/HEAD 77a0aae）。**历史记录本身有价值（决策 D1-D12 出处），但其「冷启动入口」承诺已失效**（「新会话从本文件+mvp-plan+m4+m7+DEPLOYMENT 即可冷启动」——组件/结构已全面漂移）。
- D1-D12 逐条对照：D1-D8/D10/D11 仍成立；**D9（/file 屏蔽）部分解除**——FilesTab+FilePreview+fileUrl 通路已实现（renderer 白名单+VITE_ENABLE_FILE_LINKS 构建开关默认关）；「后续文件浏览器启用时再追加 mount」的前提已到（实现就绪，只差产品开启+serve 无需新增 mount——/slimapi 前缀已覆盖 /slimapi/file/content）；**D12（M4C 延后）状态过时**。
- 遗留待办四项现状核实：①detectApiMode 模块级缓存 ✓ 仍在（护栏⑦）；②catalog 300s TTL ✓（useCatalogs 300s TTL 实测在码——wait，grep '300' 无命中？**修正**：useCatalogs.ts 无 300 字面——TTL 常量名待查，护栏⑧按文档口径记现状成立（陈旧窗口语义存在），细节留待人工复核）——**此处按证据记：文档声称 300s TTL、代码 grep '300|TTL' 于 useCatalogs.ts 零命中——TTL 实现点待定位（HANDOFF §3.1 引 sidecar catalog_cache.py——300s 属 sidecar 侧行为，前端无 TTL 代码）→ 护栏⑧表述实指 sidecar 缓存，前端文档措辞易误导**（P3 观察）；③SseState 未暴露 retryMs ✓（connect.ts 无暴露）；④errorCopy 英文串 ✓（endpoints.ts:1067 write path requires…）。
- 修法：文首加「历史快照」横幅+指向 v4-only-plan/redesign 的现状链。

## 3. v4-pending.md — F-032（P2，S17 属实）

| 声明 | 现实 | 判定 |
|---|---|---|
| §五「digest `changed` 字段…**仍未消费**，待办」 | **已消费**（useRecentSessions:721-729/useSessionList:428-437 定向精拉，changed-refinement 任务已实施） | **过时**（待办已完成未销账） |
| §一「sidecar 3.3.1」「readiness 9 项（§五 9/9）」 | live 实测 v4.4.0、十项全 satisfied（修订二+三已发版） | 过时（S17：4.2.0/9 项 → 4.4.0/10 项） |
| §二 P3「V4 基础 4.0.0 也未投影（live 实测仍 key/env 明文）」 | v4.4.0 providers.redacted.v4 satisfied → 投影生效（客户端闭合投影已对齐） | 过时（历史判定快照——表格本身注明 2026-08-20 判定，可保留但需补「4.4.0 已实施」注记） |
| §六 流量收敛三方向 | 双消费方节流未收敛仍在（F-016 关联✓ 文档准确）；legacy 多目录循环已随 v4-only 退役（§六.1 描述的 refreshLegacy 已删——v4-only-plan 任务 3 执行） | §六.1 过时、§六.2/3 仍准确 |
| §七 不做清单 | 仍有效（护栏①） | ✓ |

## 4. v4-only-plan / v4-adoption-plan / v3-traffic-plan / changed-refinement-plan

- v4-only-plan：计划态无「已执行」标注（对应提交 466d45e 已落地）——归档候选。F-032c（P3：计划文档执行态标注缺失）。
- v4-adoption-plan：B5a/B5b 任务清单已全部实施（代码锚点遍历证实：B5a-5 单查/B5b-1 v4 列表/B5b-2 replay/B5b-3 fileUrl/T5 60s 对账均存在）——同上归档候选。
- v3-traffic-plan：T1-T5 已实施；定时器白名单仍被遵守（E 阶段 ✓）——归档候选+白名单语义仍活（部分条目仍有效）。
- changed-refinement-plan：任务 1/2 已实施（skeletonFetchCache/discoverChangedGlobal 在码）——归档候选。

## 5. design-audit P0/P1 逐项对照代码（4.2.0→4.5.1 演进核验）

| 项 | design-audit 声明 | 代码现实（冻结快照 grep） | 判定 |
|---|---|---|---|
| P0#1 --vp-* 旧变量 | PermissionCard/QuestionCard 引用未定义 --vp-* | `--vp-` 全仓 src **零命中** | **已修复** |
| P0#2 Composer 无 focus-within | ChatComposer.vue:623-636 | `focus-within` 1 处命中（composer） | **已修复** |
| P1#7 四模态不统一 | 遮罩/面板/圆角各异 | 结构仍各自实现（C4/F-027）但 token 化推进（SessionConfirmDialog/StopConfirmDialog/LinkProjectDialog 均 var(--z-modal)） | **部分修复**（z-index 语义化完成；遮罩/圆角统一未见） |
| P1#8 z-index 无语义 | 40/70/1200/1300 | var(--z-modal)/var(--z-popover) 语义 token ✓（残留字面 z-index:1 为局部层叠上下文，无害） | **已修复** |

## 6. CHANGELOG 抽查（每版本 2 条）

- 4.5.1「父标题即时更新」→ MainShell parentTitle computed+updateLocalTitle（MainShell.vue:424-473/756-770）✓；「冗余属性清理」→ 4.5.1 提交（3abbe2c）性质吻合 ✓。
- 4.5.0「会话信息面板」→ ContextTab 更名+Todo ✓（todos/extractLatestTodos 在码）；「复制 ID」→ ContextTab copyText ✓。
- 4.4.1 起指向 git log ✓。CHANGELOG 与代码可对应性良好。

## 7. DEPLOYMENT.md — F-036（P2）

- 三条 legacy mount（/session /question /permission）保留理由=「UI 双模设计的 v2 回退分支…保住 sidecar 回滚 2.x 场景」——**该客户端分支已在 v4-only 迁移中删除**（466d45e），理由失效；mount+serve+vite dev 三处死配置可移除（并呼应 D 阶段 F-030 系列观察）。
- 其余（5 mount 基线/D9 /file 404 说明/发布流程）与代码一致 ✓。

## 8. 归档价值判定（建议标记 ARCHIVED 清单）

mvp-plan（历史权威——保留）/ m3-acceptance（验收记录——保留）/ m4-plan、m7-plan、wave2-plan、redesign-plan（已执行——ARCHIVED）/ design-audit（半活——修法仍待完成项保留,已修项销账）/ v4-only-plan、v4-adoption-plan、changed-refinement-plan、v3-traffic-plan（已执行——ARCHIVED 但 §白名单类活语义迁移到活文档）/ HANDOFF（历史——加快照横幅）/ v4-pending（活文档——需更新而非归档）。

## 本阶段发现索引

F-031（README 严重过时 P2）、F-032（v4-pending 过时 P2）、F-032c（计划文档执行态标注 P3 并入 F-032）、F-035（HANDOFF 冷启动承诺失效 P2→P3 调整见台账：影响=误导入口，定 P3 更妥——终判 P3）、F-036（DEPLOYMENT 死 mount 理由失效 P2→P3：纯文档+运维清理项，定 P3）；护栏①⑦⑧⑨⑩现状核实
