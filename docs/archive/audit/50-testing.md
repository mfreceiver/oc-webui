# 50-testing.md — Phase F 测试与可验证性审计（只用一手证据）

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/50-testing.md。
> 数据：冻结副本 glob+it/test 计数（命令留痕于本节各表）；vitest 运行 68 文件/1415 用例全绿（CMD-002，13s）。

## 1. 真实覆盖盘点（双向矩阵结论）

**78 源文件（42 ts+36 vue）→ 66 有对应 *.test.ts；12 无**：

| 无测试文件 | 判定 |
|---|---|
| **src/api/health.ts** | **P2 缺口（F-033）**：checkVersionGate 边界值/compareVersions/probeEndpoints/versionGateFromApiError 全部零直接测试，且唯一消费者 MainShell.test.ts:60 **将 checkVersionGate mock 掉**——fail-closed 门闩的高风险判定逻辑（区间比较/词法校验）无任何真实覆盖 |
| src/api/protocol.ts | 类型+常量声明文件；可接受（消费于 endpoints.test） |
| src/components/chat/UserMessageRow.vue | 组件缺口（v-html 渲染分支/摘要截断）——P3（AssistantMessageRow 有 4 用例覆盖对称路径） |
| src/components/panes/DiffTab.vue | **P3 缺口**：diff 渲染+expand 消费（getExpand 第二消费者）零覆盖 |
| src/components/panes/LinkProjectDialog.vue | P3 |
| composables useBreakpoint/useElapsedTimer/useRightPane | 小工具（<60 行）；useRightPane 为 tab 状态——P3 |
| App.vue/main.ts/router/index.ts/icons.ts | 脚手架/资源；可接受 |

**§1.2「已证伪警示」终判**：ChatView 有 96 用例（2737 行测试）、ChatComposer 25、ChatMessageList 15——「无测试」二手结论**证伪**；真实缺口是上表 12 文件而非传闻清单。

## 2. 大文件覆盖深度（五组抽样 10 用例断言质量）

- endpoints.test（166 用例）：抽样 6——**精确断言**（toEqual 全形状 + pathOf/queryOf URL 级断言，:340-379）；无快照断言滥用。
- MainShell.test（67）：启动链三闸 fail-closed 行为断言（:349「gate fail → 探测/SSE/下游全不发生」——副作用级断言，高质量）。
- ChatView.test（96）：交接门 F10-F15 系列因果用例（复杂逻辑覆盖充分）。
- useMessages.test（69）/useRecentSessions.test（64）：代次/节流/恢复语义用例密集。
- **mock 密度**：全仓最高 MainShell.test 3 个 vi.mock——低；**mock 失真**：S1（ChatMessageList.test.ts:83 selectedWireVersion:2——生产恒 4，误导性 fixture，F-010）；MainShell.test.ts:106 health fixture 用 `api_version:2, accepted:[2,2]`（v2 形状！——同族失真，v4 应为 [3,4]，F-010b 并入）。

## 3. 契约 fixture 覆盖

| 面 | 覆盖 | 判定 |
|---|---|---|
| readiness/post-actions 门控 | endpoints.test:1967-2034（门控通过 POST/门控不通过 PATCH 回归锚定）| ✓（但 readiness 载荷形状只 1 处——十项全集/discovery contradiction **零 fixture**（与 F-007 实现缺口一致） |
| 72 格降级矩阵前端可遇分支 | useRecentSessions.test（degraded 6 文件/invalid_cursor 2/auxiliary_unavailable 2）| ✓ 可遇分支（Class A degraded/503 带 cursor/invalid_cursor 退避）有覆盖；**无 422/roots 参数负向 fixture**（客户端不发，不可达——合理缺席） |
| resync 四 reason | 8 个测试文件（connect/replay/useTokenStream/useMessages/MainShell）| ✓（含未知 reason 容忍） |
| §13 字段真值表 | tokens null/缺失/partial（endpoints.test+ContextTab.test 29 用例）| ✓ 真值表三分支覆盖 |
| §16 POST 族 | endpoints.test:1983-2034（POST/PATCH 双通道+body 断言）| ✓ |
| providers v4 投影 fixture | projectProviders 校验用例 | ✓（但 limit 修订三形状无 fixture——与 F-015 一致缺口） |
| q/p envelope（authoritativeDirectories） | 3 文件（null/数组 partial/截断？——**truncated 字段零 fixture**，与 F-019 一致） | ✓- |

## 4. tests/ 两文件有效性

- visual-contract.test.ts / batch-c-motion-contract.test.ts：**纯静态扫描契约**（grep 源码断言视觉常量/动效参数存在）——价值=防视觉回归漂移的低成本哨兵；盲区=不渲染组件（行为盲区由各自 *.test.ts 补）。定位合理，P3 保留。

## 5. 未测行为清单（C1/C2 发现中无覆盖者）

1. checkVersionGate 边界值表（min==max/client==min/client==max/字符串数字拒绝）——建议 8 用例直测（F-033）。
2. epoch 变化→epochBump→在途 304 快照拒写（etagCache 双 CAS 有 15 用例 ✓；MainShell epoch 决策集成路径有 ✓）——已覆盖，撤列。
3. getExpand 错误族（expand_category_mismatch 等）——ExpandCard 只测 loading/failed——P3 建议补。
4. 60s catchUpPoll 的 304 等价跳过分支——useMessages.test 有 catchUp 用例（69 中含）✓（撤列）。
5. DiffTab expand 消费（见 §1）。
6. F-001 类 wire 数值时间戳 fixture——**外部并发修复已补该用例**（incident-2 diff 自带 useSessionList 数字时间戳用例）——佐证缺口存在且已在他处修复。

## 6. 测试基建

- vitest.config.ts（689B）：environment happy-dom+setup——coverage 未开启：**无覆盖率量化**（本审计覆盖矩阵为文件级+用例级手工口径；行覆盖率不可得——P3 观察）；npm test 稳定性：隔离副本单次全绿 13s（CMD-002），R4 复跑比对见 R4 节。

## 本阶段发现索引

F-010（S1 mock 失真+MainShell v2 fixture 并族）、F-033（新：checkVersionGate 零真实覆盖 P2）、F-034（新：DiffTab/UserMessageRow 组件缺口 P3）
