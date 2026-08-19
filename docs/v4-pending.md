# V4 待办与协议依赖清单

> 维护说明：本文档跟踪「等 SlimAPI 协议演进才能做」的需求。sidecar 所有者已于 2026-08-19 逐项判定（会话 ses_fe586678bffeu40JMBOQUBN4Ww，判定原则「V3 冻结语义不改；判定=现在能拿到什么」），本文档为其权威落地。

## 一、V4 发布闸门（D13，硬约束）

- V4 能力只进 dev 分支，SlimAPI V4 正式发版前生产仍走 wire=3。
- 版本号 = app major 跟随 SlimAPI wire major（当前 3.x.x）；V4 发版后成套切 4.x.x + `v4.0.0` tag。
- 不新增自定义请求头（X-Client-Version 已禁用）；版本协商走 `?v=` query 与 versions 端点。

## 二、判定总表（2026-08-19 sidecar 权威判定）

| # | 需求 | 判定 | 说明 |
|---|------|------|------|
| P1 | turn 结束时间/耗时 | **两线均无**（V4 §17 non-goal） | 无 turn.* 事件、info 无 turnID/time.finished（sidecar 对 info 整对象透传不会发明）。**近似方案 V3 可用**：digest `busy↔idle` 翻转（≈turn 边沿）+ `turnIncarnation/turn` + `updatedAt` 水位 |
| P2 | 目录未归档 primary 根会话清单 | **V3 组合已达成，关闭** | `GET /slimapi/sessions?v=3&roots=true&directory=X` + 前端过滤 `time.archived` + digest `archived` 帧增量失效——即现役 `projectGroups` 实现。V4 反而 directory 退役（400），按目录过滤是 V3 专属 |
| P3 | providers 服务端脱敏 | **必须 V4** | V3 是 raw 受控代理（契约 §10.a 冻结 2xx body 逐字透传，key/env/options 原样到达）；V4 契约 §12 已定义白名单投影（feature ID `providers.redacted.v4`，readiness 门控），未实施。V3 缓解仅部署面；前端把 key 视为「存在但永不消费」（闭合投影已做） |
| P4 | 切 4.x.x 版本线 + v4.0.0 tag | **等 SlimAPI V4 正式发版** | 见 §一 |
| P5 | SSE 协议正式化 | **必须 V4**（契约 §7：id: g:<epoch>:<seq> 协议级行、meta epoch+seqBase、Last-Event-ID 四类 resync、有界重放、断连 barrier） | V3 §7 冻结帧形零变化；serverTime 任何版本都未纳入（epoch 是 boot nonce 非墙钟） |
| P6a | ETag/304 条件请求 | **V3 已有，前端接入即得** | sessions/messages 均输出 ETag+Vary，支持 If-None-Match（含 *）。注意：响应带 `Cache-Control:no-store` 浏览器不自动缓存——**前端需自存 ETag 下轮注入**；勿自造 Accept-Encoding 变体（304 判定是 coding-specific 单候选）。此前"sidecar 不支持"为误判（假 ETag 值不匹配当然 200） |
| P6b | 消息 after 前向游标 | **两线均无** | 上游 v1.18.18 MessageV2.page() 仅支持 before 向后 keyset，sidecar 无法独立合成。**V3 等效增量路径**：digest `messageID/updatedAt` 水位判断哪条变了 → 定向重拉带 If-None-Match（未变 304≈0 body）；翻旧页继续 before |
| P6c | digest 内嵌 status | **V3 已有，前端未消费** | session.digest 已携带 `status`（恒字符串 busy/idle）、`turnIncarnation+turn`、`lastError`（sticky，busy 时显式 null 清除）、`archived/deleted`、`messageID/updatedAt`。边界：digest 无 retry（上游 SSE 只发 busy/idle，retry 仅 status API）；初始快照仍需一次 status 调用；`changed` 字段需 sidecar ≥3.3.0（当前挂 3.1.0） |
| — | 版本承载 | 零 V3 新发版需求 | "V3 可用"项均为已交付能力；唯一版本敏感 digest `changed` 需 ≥3.3.0（已有 minor）；无 v3→v4 自动回退，升级显式 `?v=4` |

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

- **SlimAPI V4 发版** → 启动 P4 成套切换（dev 分支回归 P3/P5 接入再正式发布）。
- **sidecar 升 3.3.0** → 可消费 digest `changed` 字段（§三.2 增量失效更精细）。
- **§三 前端接入完成** → 复测日志验证流量下降（sessions upIn / status downOut）。

## 六、流量收敛（前端可先行，不依赖 V4）

事实基础（2026-08-19 日志分析 + 代码核查）：前端**无周期轮询**，全部重拉由 SSE `session.digest` 驱动；放大器在于——

1. **legacy 多目录循环**：`useRecentSessions.refreshLegacy` 对每个收藏目录循环拉全量 `getSessions`（22 目录 = 最多 22 请求/次 refresh）。收敛方向：digest 帧带 `directory`，重拉时仅刷新对应目录（定向增量），全量 refresh 留给 resync/手动。
2. **双消费方各自节流**：`useSessionList` 与 `useRecentSessions` 对同一 digest 风暴各自维护 5s trailing 节流窗，等效双倍重拉。收敛方向：共享节流窗或合并为单一 digest→refresh 消费链。
3. **refresh 减载**：digest 触发的会话列表刷新可用更小 limit（列表只展示 top-N）。

> 与 §三.1/.2 叠加：ETag 让未变请求归零 body，digest status 消费让 status 拉取仅剩初始快照+retry 补偿。

## 七、明确不做（已决策，勿重新打开）

- 归档视图/恢复 UI（D3）；`POST /session/{sid}/model` 会话级模型持久化（D1）；`/context` 聚合端点（当前轻量算法已接受）；attach/detach 进 SlimAPI 全局状态（纯 localStorage，D-本地能力）；新增自定义请求头（禁止）。
- turn 正式生命周期（V4 §17 non-goal，sidecar 侧确认不再追）；after 前向游标（上游 MessageV2 无能力，等上游演进再议）。
