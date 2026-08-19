# V4 待办与协议依赖清单

> 维护说明：本文档跟踪「等 SlimAPI 协议演进才能做」的需求。sidecar 所有者已于 2026-08-19 逐项判定（会话 ses_fe586678bffeu40JMBOQUBN4Ww，判定原则「V3 冻结语义不改；判定=现在能拿到什么」），本文档为其权威落地。

## 一、V4 发布闸门（D13，硬约束）

- V4 能力只进 dev 分支，SlimAPI V4 正式发版前生产仍走 wire=3。
- 版本号 = app major 跟随 SlimAPI wire major（当前 3.x.x）；V4 发版后成套切 4.x.x + `v4.0.0` tag。
- 不新增自定义请求头（X-Client-Version 已禁用）；版本协商走 `?v=` query 与 versions 端点。
- **2026-08-20 live 探测**：V4 4.0.0 已发布（`current:4, available:[3,4]`，sidecar **3.3.1**），但修订面 5 项（providers.redacted / session.single.projection / messages.expand / **representation.vary** / method.boundary）**全部未实施**——`capabilities["4"]` 仅 `{globalSessions, auxiliaryFilters, sseReplay, qpImmediateFull}`，无 readiness 门控。实测：v4 providers 仍 raw 透传（key/env 明文）、**v4 sessions 200 无 ETag/Vary**（v3 有；v4 messages 有）。→ **缓切决策**：representation.vary.v4（sessions ETag）satisfied 前不整体切 wire=4，否则 T1 流量收敛在 sessions 大头（11,930 次/天）直接回退。版本线维持 3.x.x。

## 二、判定总表（2026-08-19 sidecar 权威判定）

| # | 需求 | 判定 | 说明 |
|---|------|------|------|
| P1 | turn 结束时间/耗时 | **两线均无**（V4 §17 non-goal） | 无 turn.* 事件、info 无 turnID/time.finished（sidecar 对 info 整对象透传不会发明）。**近似方案已实施**（useTurnEdges，80e0cee T4）：digest busy↔idle 边沿 + turnIncarnation/turn watermark + messageID 绑定 |
| P2 | 目录未归档 primary 根会话清单 | **V3 组合已达成，关闭** | `GET /slimapi/sessions?v=3&roots=true&directory=X` + 前端过滤 `time.archived` + digest `archived` 帧增量失效——即现役 `projectGroups` 实现。V4 反而 directory 退役（400），按目录过滤是 V3 专属 |
| P3 | providers 服务端脱敏 | **必须 V4 修订面** | V3 契约 §10.a 冻结 raw 透传。V4 基础 4.0.0 **也未投影**（2026-08-20 实测 `?v=4` 仍 key/env 明文）——需修订面 `providers.redacted.v4` readiness satisfied。前端闭合投影已做（key 存在但永不消费） |
| P4 | 切 4.x.x 版本线 + v4.0.0 tag | **缓切**（见 §一 2026-08-20 探测） | V4 已发布但 `representation.vary.v4`（v4 sessions ETag）未 satisfied → 切换即丢 sessions 304 收益（11,930 次/天大头）。等修订面就绪再成套切 |
| P5 | SSE 协议正式化 | **V4 已交付**（`capabilities["4"].sseReplay:true`，live 实测） | v4 SSE：业务帧 id: seq 单调 + Last-Event-ID 重放 + slimapi.meta(epoch/seqBase) + resync 四类。切 wire=4 即得；v3 帧形冻结不变 |
| P6a | ETag/304 条件请求 | **V3 已有，已接入**（80e0cee T1） | etagCache（generation CAS）+ modeGet 条件通道；getSessions/getSessionStatus/getMessages 三端点。**v4 sessions 暂无 ETag**（representation.vary.v4 修订中）——缓切主因 |
| P6b | 消息 after 前向游标 | **两线均无** | 上游 MessageV2.page() 仅 before keyset。**双轨 catch-up 已实施**（80e0cee T5）：digest 快路径 304 + 60s 对账兜底 + resync 失效重拉 |
| P6c | digest 内嵌 status | **V3 已有，已消费**（80e0cee T2） | 权威帧双写 list+recent status store，免 status 补偿拉取。**sidecar 3.3.1 ≥3.3.0 → digest `changed` 字段现已可用**（此前 3.1.0 不可），可作为后续精细化失效触发器 |
| — | 版本承载 | 零 V3 新发版需求 | sidecar 已 3.3.1（was 3.1.0）；无 v3→v4 自动回退，升级显式 `?v=4` |

## 三、V3 立即可接入的前端工作项（不依赖任何 sidecar 发版）

1. **ETag 自存注入**：fetch 层缓存各端点最近 ETag，重拉时注入 If-None-Match → 未变 304≈0 body。直接命中 sessions 11,930 次/天 upIn 69.4MB 大头。
2. **digest status 消费**：用帧内 `status/turnIncarnation/turn/lastError` 驱动徽标与 busy 判定，digest 到达即免拉 /slimapi/sessions/status（2,041 次/天 downOut 45.2MB 负节省大头）。初始快照仍拉一次；retry 态仍走 status API。
3. **turn 耗时近似显示**：digest busy↔idle 翻转作 turn 边沿 + turnIncarnation/turn 对齐 → LLM 消息 footer 显示服务端权威边沿耗时（替代纯客户端墙钟）。
4. **§六 流量收敛**（legacy 定向刷新/共享节流窗/refresh 减载）——与 1/2 叠加生效。

## 四、挂起协调事项

| # | 事项 | 对象 | 状态 | 下一步 |
|---|------|------|------|--------|
| C1 | V4 能力矩阵答复 | oc-slimapi 会话 ses_fe586678bffeu40JMBOQUBN4Ww | **已回复**（2026-08-19 逐项判定，即 §二） | 前端按 §三排期接入；V4 项随其 readiness 排期 |
| C2 | 消息元数据契约确认 | 同上 | 已答：info 整对象透传、无 turnID/time.finished 发明计划 | P1 走近似方案关闭 |

## 五、触发条件摘要

- ~~SlimAPI V4 发版~~ → **已发版**（2026-08-20 探测 current:4）。P4 切换改挂新条件：**修订面 readiness 出现且 `representation.vary.v4` satisfied**（`capabilities["4"].readiness.satisfied` 按 feature ID 查，`ready` 只是聚合指示器）→ 届时成套切 wire=4 + 4.x.x 版本线 + `v4.0.0` tag，同步接入 providers.redacted/session.single.projection/messages.expand/method.boundary。
- **sidecar 已升 3.3.1**（was 3.1.0）→ digest `changed` 字段现已可用（v4-pending §二 P6c）：可作为 digest 触发刷新的精细化门（`changed:['messages']` 才重拉消息），是 §六.3 refresh 减载的天然信号。待办。
- ~~§三 前端接入完成~~ → **已完成**（80e0cee T1/T2 + 双轨 catch-up T5）→ 复测日志验证流量下降（判据：sessions 降 ≥70%/status<300 次/304>60%，未达回退）。
- **readiness 载荷矛盾**（unknown ID/子集判定不一致/expand 与 satisfied 不一致）→ 放弃修订面、维持 4.0.0 行为、按运维渠道上报（契约指南规定）。
- **用户将在 V4 正式上线时主动通知**（2026-08-20 约定）。届时执行协议适配+新能力消费，清单：
  1. 重探测 `/slimapi/versions`：确认 `capabilities["4"].readiness` 存在且按 feature ID 查 `representation.vary.v4 ∈ satisfied`（v4 sessions ETag 实测 304 往返为准，非仅声明）；载荷矛盾则上报并维持缓切。
  2. 成套切换：`CLIENT_SUPPORTED_WIRE` 加 4 → 协商选 4 → 全量回归（build+vitest+双入口冒烟）。
  3. 版本线：`pnpm version` 切 4.0.0 + tag，`X-Client-Version` 随 src/version.ts 自动跟随。
  4. 新能力消费（各自独立，按 satisfied 逐项开）：SSE 重放（Last-Event-ID 断线续传替代 60s 对账盲区兜底的减载）、`providers.redacted.v4`（getProviders 可撤前端闭合投影降级为服务端权威）、`session.single.projection.v4`（tokens_* 五平铺列 → ContextTab 上下文长度改服务端权威，撤客户端估算）、`messages.expand.v4`（expand href 视图一致）、`method.boundary.v4`（405 method_not_applicable 错误文案）。
  5. 流量复测：对账 v4 下 304 占比不劣于 v3 基线。

## 六、流量收敛（前端可先行，不依赖 V4）

事实基础（2026-08-19 日志分析 + 代码核查）：前端**无周期轮询**，全部重拉由 SSE `session.digest` 驱动；放大器在于——

1. **legacy 多目录循环**：`useRecentSessions.refreshLegacy` 对每个收藏目录循环拉全量 `getSessions`（22 目录 = 最多 22 请求/次 refresh）。收敛方向：digest 帧带 `directory`，重拉时仅刷新对应目录（定向增量），全量 refresh 留给 resync/手动。
2. **双消费方各自节流**：`useSessionList` 与 `useRecentSessions` 对同一 digest 风暴各自维护 5s trailing 节流窗，等效双倍重拉。收敛方向：共享节流窗或合并为单一 digest→refresh 消费链。
3. **refresh 减载**：digest 触发的会话列表刷新可用更小 limit（列表只展示 top-N）。

> 与 §三.1/.2 叠加：ETag 让未变请求归零 body，digest status 消费让 status 拉取仅剩初始快照+retry 补偿。

## 七、明确不做（已决策，勿重新打开）

- 归档视图/恢复 UI（D3）；`POST /session/{sid}/model` 会话级模型持久化（D1）；`/context` 聚合端点（当前轻量算法已接受）；attach/detach 进 SlimAPI 全局状态（纯 localStorage，D-本地能力）；新增自定义请求头（禁止）。
- turn 正式生命周期（V4 §17 non-goal，sidecar 侧确认不再追）；after 前向游标（上游 MessageV2 无能力，等上游演进再议）。
