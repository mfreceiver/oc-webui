# oc-webui v4 全面审计方案（AUDIT-PLAN）

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/AUDIT-PLAN.md。
> 版本：1.4（2026-08-20；经 rev-sgpt 四轮门控审阅迭代，本版落实第四轮 2 条 MUST-FIX：RUN_DIR 不可用分支全局封闭、mkdir 候选不再丢弃 stderr，及 verify_copy 单次调用；第三轮 4 条已确认解决 3 条）
> 执行者：无人值守审计 agent（勤奋模式，无工作量/时长限制）
> 审计对象：`/home/mar/personal_projects/oc-webui`（git 仓库，Vue 3 + TS 前端，v4.5.1）
> 方案性质：本文件是唯一执行依据。执行过程中**不得向任何人提问**；所有无法决断的事项按 §13 的规程落档，不得中止、不得改道、不得臆断。

---

## 0. 审计目标与总纲

对 oc-webui（oc-slimapi 的 Web 前端）进行一次**只读**的全面审计，产出一份可执行整改的发现台账与系列报告。核心命题：

1. **v3 协议可淘汰性**：前端是否已完全不依赖 v3；残留物（常量、命名、防御代码、注释、测试 mock）的全量台账与处置建议。
2. **legacy / 透传遗留**：`LegacyContent`、`LegacyEntry`、索引签名透传、旧草案防御分支等遗留构件的逐项定性。
3. **v4 全面取代 v3 验证**：逐功能面验证 v4 路径已覆盖 v3 曾提供的全部能力，无功能退化。
4. **契约清晰完整度**：前端实现与 `v4-contract.md` 的逐节符合性矩阵（含 readiness 十项、discovery contradiction 七条件、§13 单查 parity、§16 POST 等效族、§7 SSE、§12 providers 投影）。
5. **代码质量**：上帝文件、状态机、模块化、冗余、命名与注释时效。
6. **安全性**：markdown/XSS 防线、URL 注入、v-html 污染追踪、数据与依赖面。
7. **测试与可验证性**：真实覆盖盘点（不得沿用任何二手结论）、质量抽样、缺口清单。
8. **文档与元信息时效**：README/CHANGELOG/docs/*.md 与代码现实的偏差。
9. **性能与流量**：SSE 重连、周期对账（契约必选）、digest changed 消费、流量收敛待办。
10. **自由探索**（§11）：有边界的开放侦查，只记录发现、不产生疑问。

### 0.1 硬性红线（违反任何一条即本次审计失败）

- **真实仓库只读**：不得修改、新建、删除 `/home/mar/personal_projects/oc-webui` 中的任何既存文件（源码/测试/配置/文档，含本方案文件 AUDIT-PLAN.md）。真实仓库中**唯一**允许的写入是：在 `docs/audit/` 下**新建** §14.1 清单列名的报告与证据文件（create-only：若同名文件已存在且非空，本轮实际文件名定为 `<名>-2.<ext>` 并登记进 A1 的「产出文件映射表」——该映射表是本轮全部产出文件名的唯一权威，后续所有引用与 R5 验收以映射表为准；禁止覆盖）。其余一切临时产物只写入 `/tmp/opencode/`（本轮唯一运行目录 `<RUN_DIR>`，见 A1）。
- **动态命令隔离执行**：一切会产生副作用的命令（`npm test`、`npm run build`、`npm audit`、任何 vitest/vite/vue-tsc 调用）**只在 §4 A1 建立的本轮唯一运行目录 `<RUN_DIR>`（形如 `/tmp/opencode/audit-<时间戳>/`）中的隔离副本 `webui-run/` 内执行**，并统一重定向 npm 缓存（`npm_config_cache=<RUN_DIR>/npm-cache`）。真实仓库内禁止执行任何 npm/vitest/vite 命令。**禁止使用 `npx`**（可能触发下载）；只允许直接调用隔离副本内 `./node_modules/.bin/` 已存在的本地二进制；二进制缺失 → 该项记【无法验证】，绝不下载。
- **不吞失败、限时执行**：每条执行的命令必须记录「完整命令行、工作目录、退出码、耗时、是否超时、脱敏输出」到 `docs/audit/evidence/command-log.md`；禁止 `|| true`、`2>/dev/null` 之类掩盖退出状态/错误的写法。单命令超时（用 `timeout` 包装，退出码 124=超时）：npm test 1800s、npm run build 900s、npm audit 300s、单条 git 历史/--stat 扫描 600s、curl 8s。超时处置：基线项降【无法验证】并记录环境事实；`npm test` 超时且复跑一次仍超时 → 登记 P2 观察发现（测试套件在隔离环境无法收敛）。
- **git 只读**：只允许 `status/log/diff/show/rev-parse/blame/grep/ls-files/describe` 等读操作；禁止 commit/branch/stash/checkout/reset/tag 等一切写操作。真实仓库必须保持在审计开始时的 HEAD 与工作区状态（由 A1 冻结快照 + R4 快照比对验证）。
- **外部仓库只读参照**：`/home/mar/personal_projects/oc-slimapi/` 与 `/home/mar/personal_projects/oc-slimapi/src-ref/opencode/current` 仅为参照物，禁止改动。
- **线上探测只读且限量**（见 §2.3）：仅 GET、累计总量 ≤ 10 次请求、单次超时 ≤ 8s；禁止一切写方法（POST/PATCH/DELETE/PUT）、禁止发送 prompt、禁止修改任何会话状态；原始响应只落 `<RUN_DIR>/probe/`，仓库内证据必须脱敏（§2.3 规则）；探测失败按 §2.3 确定性规则处理，不重试超限。
- **禁改依赖**：不执行 `npm install/add/update/uninstall`（隔离副本内也不行，保持证据环境与真实仓库一致）；`npm audit` 属只读注册表查询，允许（单独计时，不计入 §2.3 的 10 次本地探测额度）。
- **不臆断**：每一条发现必须附 `文件:行号` 与可复现命令/引文；行号必须基于 A1 冻结快照（§4）重新定位（本方案给出的历史行号只是**线索**，不是事实）。
- **不提问**：方案已消除全部歧义点；遇边界情况按 §13 规程处理。

### 0.2 判定体系（两轴，全方案统一）

每条发现/矩阵条目同时标注两个独立维度，**不得混用**：

**轴一：结论**（实现与依据权威的关系判定，五选一）

| 结论 | 含义 |
|---|---|
| 符合 | 实现与依据权威（冻结契约/文档/决策）一致 |
| 偏差 | 实现与依据权威不一致（必须同时给出两侧原文） |
| 有意决策 | 看似偏差但属文档化有意取舍（必须引用决策出处，并通过前提有效性检查，见 §1.5 末条） |
| 不适用 | 依据权威对该条目不约束本对象 |
| 无法验证 | 证据不可得（必须填写「无法验证原因」与建议获取途径） |

**轴二：证据状态**（证据置信度，二选一）

| 证据状态 | 含义 |
|---|---|
| 已确认 | 有决定性证据（代码+引文/命令输出+退出码）；P0/P1 须另满足 R1 第二证据链方为已确认（缺链→待复核，**严重度不变**） |
| 待复核 | 有初步证据但未经第二链/交叉验证 |

B1 的处置建议（删除/改名/保留/待裁决）、B4 的符合性状态等，一律映射到上述两轴 + 独立的处置建议字段，**不得另造状态集合**。

### 0.3 严重度（按实际影响定级，全方案统一）

- **P0**：影响为——可利用安全漏洞 / 数据完整性破坏 / 核心功能故障 / 发布阻断（如构建损坏且非环境因素）。严重度**只表达影响**；证据充分度由轴二单独表达，「P0+待复核」是合法状态（按 R1 收敛，并在 REPORT「高影响待复核项」单列）。
- **P1**：高影响——影响协议正确性的契约违约、重大结构性债务（关键路径上帝文件/竞态缺陷）、严重失真且误导维护决策的文档、高风险逻辑的测试重大缺口。
- **P2**：中影响——命名误导、过时注释、轻度冗余、文案不一致、轻度契约漂移、测试盲区。
- **P3**：低影响观察、风格问题、**前提仍成立的**已文档化已知权衡的现状确认。

定级规则：契约偏差按其协议影响落 P0-P2（**不自动 P0**）；基线 test/build 失败按实际影响定级（构建损坏=发布阻断→P0 候选；局部 flaky→P1/P2）；自由探索发现按性质正常定级（**不强制 P3**，低影响者自然留在 P3）。

---

## 1. 项目事实基线（2026-08-20 快照，供定位；**全部须以 A1 冻结快照重新核实**）

> 本节是方案编写阶段的探索结论。代码会漂移，**每一条引用前必须基于冻结快照重新按符号/内容定位**。其中已标注「已证伪」的条目说明二手结论不可信，必须以一手证据为准。

### 1.1 技术栈与规模

- Vue 3.5 + TypeScript 6.0 + Vite 8 + vitest 4 + vue-router 4（hash 模式）；运行时依赖仅 `vue/vue-router/markdown-it/dompurify/shiki`；Node ≥ 24；`package.json` version 4.5.1。
- 规模基线：src+tests 约 44,218 行；非测试源码约 20,757 行 / 42 个 .ts + 36 个 .vue；测试 66 文件约 23,461 行。
- 命令：`npm test`（vitest run）、`npm run build`（vue-tsc -b && vite build）、`npm run dev`。

### 1.2 关键文件（历史行号，仅作定位线索）

| 文件 | 基线行数 | 角色 |
|---|---|---|
| `src/api/endpoints.ts` | 1589 | #1 上帝文件：全部 REST 端点 + 协商层 |
| `src/views/MainShell.vue` | 1554 | #1 上帝组件：启动链/SSE/选择/卡片/对话框/拖拽 |
| `src/components/chat/ChatView.vue` | 1236 | 消息视图：滚动/流式/分组/重试 |
| `src/composables/useMessages.ts` | 886 | 消息 CRUD/分页/digest/回合边 |
| `src/composables/useRecentSessions.ts` | 793 | 会话列表/翻页/收藏/降级 |
| `src/api/protocol.ts` | 612 | 协议类型+常量单一事实源 |
| `src/composables/useSessionList.ts` | 557→303(两说) | 会话列表（可能与 useRecentSessions 冗余） |
| `src/api/client.ts` | 418 | fetch 封装/重试/错误解析 |
| `src/api/health.ts` | 364 | health/版本门闩/probeEndpoints |
| `src/sse/connect.ts` | 120 | 控制流 SSE 连接 |
| `src/composables/useTokenStream.ts` | 488 | token 流 SSE/重连/缓冲 |
| `src/markdown/renderer.ts` | 473 | markdown 渲染 + 四层安全防线 |

已知大型测试：`src/components/chat/ChatView.test.ts`（基线 2737 行，**存在**）、`src/api/endpoints.test.ts`（2447）、`src/composables/useMessages.test.ts`（1620）、`src/views/MainShell.test.ts`（1572）。
**已证伪警示**：早前一份探索报告称 ChatView/ChatComposer/ChatMessageList 等无测试——其中 ChatView 一说已被 `wc -l` 证伪。测试缺口的真实盘点必须由你亲自 glob+交叉核对完成（§9），不得引用任何二手清单。

### 1.3 协议状态基线

- 提交 `466d45e refactor(api)!: v4-only——移除 v2/v3 兼容车道`（36 文件 +940/−2452）后，运行时恒 `?v=4`，协商 fail-closed（`unsupported_version`）。
- 协商门闩（线索）：`detectApiMode()`（endpoints.ts:134-148，模块级缓存）→ `probeApiMode()`(:177-228) → `selectWireVersion(CLIENT_SUPPORTED_WIRE=[4], available)` 且 `v4FeatureEnabled(4, caps, 'globalSessions')`。
- 细粒度门闩：`sessionPostActionsEnabled()`（endpoints.ts:169-175）查 `readiness.satisfied` 含 `'session.post-actions.v4'`；消费点 `archiveSession`(:1147)/`deleteSession`(:1175) 双通道（POST vs PATCH/DELETE）。
- 常量（protocol.ts）：`WIRE_VERSION=4`(:198)、`CLIENT_SUPPORTED_WIRE=[4]`(:208)、`V4_QUERY`(:179)、`V4_ERROR_CODES`(:188)、`V4_CAPABILITY_KEYS`(:213)、`V4_RESYNC_REASONS`(:228)、**`V3_QUERY`(:169)/`V3_ENVELOPE`(:244) 仍被 v4 路径使用（名称残留）**。
- sidecar 契约仓库 HEAD 基线 tag **v4.4.0**（webui 文档多处仍写 4.2.0 / readiness 9 项——时效偏差候选）。

### 1.4 已知疑点种子（18 项，直接进发现台账起审）

> 这些是方案编写阶段收集的线索，**未经确证**。逐项核实并按 §0.2 定级；核实结论无论真假都记录。行号为线索，须按冻结快照重定位。

| # | 疑点 | 线索位置 |
|---|---|---|
| S1 | 测试 mock `selectedWireVersion: 2`（全仓唯一 wire=2 残留） | `src/components/chat/ChatMessageList.test.ts:83` |
| S2 | `V3_ENVELOPE`/`V3_QUERY` 常量名与实际语义（通用 envelope/query 字段）不符，误导维护者 | protocol.ts:169/:244 |
| S3 | 过时注释「selectedWireVersion 恒 3」 | protocol.ts:211 |
| S4 | 过时注释「v2/v3 双视图并行期」 | health.ts:59-64 |
| S5 | `apiRequest()`/`apiGet()`（client.ts）不自动加 `?v=4`——是否存在活消费者，还是废弃未删通道 | client.ts:117-147 |
| S6 | `thin_route_not_found` 被归入 `MALFORMED_RESPONSE_CODES`，语义实为「sidecar 过旧」而非「响应异常」 | errorCopy.ts:5、health.ts:331 |
| S7 | `useSessionList.loadV4Sessions` 注释与实际逻辑关系 | useSessionList.ts:222 |
| S8 | `normalizeStatusMap()` 旧草案 envelope 防御分支（v4 已不 envelope 化）可删 | endpoints.ts:863-884 |
| S9 | `PromptInput` @deprecated 别名仍在导出 | protocol.ts:489 |
| S10 | `SessionsPage.degraded` 客户端为 optional，契约 §13 修订已改 required 布尔 | protocol.ts:302-305 |
| S11 | 协商门闩只查 `globalSessions`，未按契约 §3.3 实现 readiness 十项识别 + discovery contradiction 七条件客户端分类 | endpoints.ts:210-223 |
| S12 | expand 能力探测是否读 `capabilities["3"].expand`（契约 §3.1 注记：v4 键仅在 messages.expand.v4 satisfied 后才加） | 待定位（getExpand 相关） |
| S13 | 60s 消息周期对账 timer（契约 §7.5 两视图均必选）在 v4-only 重构后是否保留 | useMessages.ts 待查（线索：约 :191-253 存在 60s 定时器） |
| S14 | digest `changed:[sid]` 字段是否已消费（线索：useRecentSessions 约 :716-723 疑似已消费——须核实真值，勿轻信任何一侧） | useRecentSessions/useMessages |
| S15 | 双消费方各自节流未收敛（v4-pending §六） | useRecentSessions/useMessages |
| S16 | README「双模协议（v3 优先）」「659 tests」等描述已过时 | README.md |
| S17 | docs 多处写 sidecar 4.2.0/readiness 9 项，实际 v4.4.0/10 项 | docs/v4-*.md |
| S18 | `pickErrorPayload()` 嵌套 `{error:...}` 防御（扁平体为主）是否仍必要 | client.ts:232-236 |

### 1.5 有意决策护栏（这些**不是**发现；引用为「有意决策」结论时须注明出处）

以下事项是项目文档化的有意决策，**禁止**作为「新缺陷」上报；但护栏只阻止「把**前提仍成立**的已知取舍误报为新缺陷」。若发现：(a) 实现超出原决策范围；(b) 决策前提已失效；(c) 影响显著扩大；(d) 文档与当前行为冲突——仍应登记真实发现，并在复核字段注明所引用护栏及其前提有效性评估：

1. **§七明确不做清单**（docs/v4-pending.md）：归档视图 UI、会话级模型持久化、/context 聚合端点、新增自定义请求头、turn 正式生命周期、after 前向游标——不做。
2. **契约 §17 non-goals**（v4-contract.md，约束对象是 **sidecar 服务能力**）：sidecar 不提供 project status/effectiveStatus/subagentList、独立 Turn 资源、exact merged、preview/generic fragment、cascade 编排、cross-session search。**前端不得假定/依赖 sidecar 提供这些被排除的服务器能力**（若发现前端依赖了 sidecar 不提供的能力——即运行时必然失败的依赖——上报「对不存在能力的依赖」）；前端本地实现或组合展示本身**不因 §17 构成契约偏差**，其合理性按产品决策与安全边界另行判断。
3. **D7**（HANDOFF.md）：放弃旧 sidecar 回退分支；**D9**：/file 端点先行屏蔽（无 tailscale mount，图片不内联）；**E3**：tailscale serve + hash 路由为硬约束（单路由全量首屏不是缺陷，除非能证明性能实证问题）。
4. **零新依赖约束**（redesign-plan.md）：不得建议引入 Pinia/UI 库/图标库等新依赖。
5. **`?directory=` 语义**（v4-only-plan.md / 契约 §5.2）：directory 退役仅限全局 sessions 列表；其余路由继续消费 directory——「残留 directory 参数」不是发现。
6. **v3 退役本身是 sidecar owner 的观测性裁决**（契约 §0）：webui 审计只确认「前端无 v3 依赖」，不裁决 sidecar 是否退役 v3。
7. **detectApiMode 模块级缓存**（HANDOFF 遗留待办，已知权衡：中途升级需整页重载）——已知，可标 P3 但须注明已文档化。
8. **catalog 300s TTL 陈旧窗口**（HANDOFF 遗留待办）——同上。
9. **SseState 未暴露 retryMs**（HANDOFF 遗留待办）——同上。
10. **composable 内部错误串英文未接 errorCopy**（HANDOFF 遗留待办）——同上，可验证现状后标 P2/P3。

---

## 2. 审计范围与外部坐标

### 2.1 主对象

`/home/mar/personal_projects/oc-webui` 全仓：`src/`、`tests/`、`docs/`、`index.html`、`vite.config.*`、`tsconfig*`、`package.json`、`README.md`、`CHANGELOG.md`、`.gitignore` 等全部纳入。`.git` 仅作历史考古（git log/blame/grep）。

### 2.2 外部参照物（只读；版本冻结规则见 A1）

| 坐标 | 用途 |
|---|---|
| `/home/mar/personal_projects/oc-slimapi/docs/specs/v4-contract.md` | **契约权威**（713 行，sidecar v4.4.0）。§B 契约符合性矩阵的唯一基准；A1 冻结其版本 |
| `/home/mar/personal_projects/oc-slimapi/docs/specs/v3-contract.md`、`v2-contract.md` | v3/v2 语义参照（判定「v4 是否全面取代」的功能清单来源） |
| `/home/mar/personal_projects/oc-slimapi/docs/specs/INTERFACE_MAP.md`、`CLIENT_CHANGES.md` | 端点映射与客户端变更要求 |
| `/home/mar/personal_projects/oc-slimapi/docs/specs/design-*.md`（v4-dbaux/v4-qp-payload/v4-selector/v4-sse-replay/message-watermark/token-stream/expand 等） | 各特性设计意图参照 |
| `/home/mar/personal_projects/oc-slimapi/src-ref/opencode/current` | 上游 opencode 源码（判定投影/字段语义差异时参照） |
| `/home/mar/personal_projects/oc-webui/docs/*.md`（15 文件） | 项目自身决策史：HANDOFF(D1-D12)、v4-only-plan、v4-adoption-plan、v4-pending、v3-traffic-plan、redesign-plan、design-audit 等 |

**契约阅读要求**：逐节精读 v4-contract.md 全文（§0-§17 + 修订一/二/三注记），并精读 v3-contract.md 的目录级结构以建立「v3 能力清单」。两份契约的阅读笔记落入 `docs/audit/evidence/contract-notes.md`（摘录规范性语句 + 编号 + **所依据的契约冻结版本标识**，供矩阵引用）。全部报告中的契约引文以 A1 冻结副本为准。

### 2.3 线上探测（可选、只读、限量、脱敏）

**基线地址选择规则（确定性）**：首选 `http://192.168.3.197:14095`（docs/v4-adoption-plan.md 的 live 探测基线）；某探测在该基地址**连续 2 次**失败（不可达/超时）后，改用 `http://127.0.0.1:4097` 对**同一探测**再试 **1 次**；仍失败 → 该探测记「环境不可达」并跳过（不得再换地址、不得再重试）。

**额度规则（确定性）**：维护累计请求计数器（含地址回退与 SSE），**总数硬上限 10 次**；达到 10 次立即终止一切探测。仅 GET；禁止任何写方法；不携带自定义头；单次超时 8s。

允许且仅允许以下探测（每项在首选地址最多 2 次 + 回退地址最多 1 次，均计入总数）：

```bash
curl -sS --max-time 8 '<base>/slimapi/versions'               # versions 载荷实测
curl -sS --max-time 8 '<base>/slimapi/health?v=4'             # health 实测
curl -sS --max-time 8 '<base>/slimapi/sessions?v=4&limit=1'   # 全局列表实测
timeout 5 curl -sN --max-time 5 '<base>/slimapi/events?v=4'   # SSE 首帧实测
```

SSE 探测说明：SSE 按设计长连不返回；`timeout 5` 强制 5s 终止**视为该探测正常完成**（退出码 124 在此场景不视为失败），只记录首帧事件名与字段名。

**敏感数据护栏（强制）**：
- 原始响应只允许暂存 `<RUN_DIR>/probe/`（仓库内**禁止**出现原始响应体）。
- `docs/audit/evidence/live-probe.md` 只记录：状态码、白名单响应头（content-type / etag / cache-control / vary / retry-after；**其余头一律不记录**，set-cookie/authorization 类绝不记录）、**字段名清单与形状断言**、脱敏后的结构示例。
- 脱敏规则：目录路径→`<dir:sha256前8>`；sid/订阅者 ID→`<sid:sha256前8>`；会话标题/消息文本/question/permission 内容/任何用户数据→`<redacted>`；token/cookie/凭证类值→**绝不记录**（连哈希都不留）。哈希在 /tmp 中对原始值计算后丢弃原值。
- 记录点：versions 的 `current/available/capabilities` 键名集合（键名可记，值若含标识性数据则脱敏）、readiness.required/satisfied 的**条数与 feature ID**（ID 是协议常量，可记）；health 蛇形字段名；sessions envelope 字段名与 degraded 存在性；SSE 首帧事件名。

---

## 3. 总体流程（九个阶段，**严格串行**，顺序执行，阶段产出独立落档）

```
Phase A 盘点校准 → Phase B 协议与契约审计(B1-B6) → Phase C 代码质量审计(C1-C5)
→ Phase D 安全审计 → Phase E 性能与流量 → Phase F 测试与可验证性
→ Phase G 文档时效 → Phase H 自由探索 → Phase R 复核与汇总(强制)
```

规则：
- **执行顺序唯一**：A→B→C→D→E→F→G→H→R，无任何并行、穿插或重排（阶段内部小节亦按编号顺序）。后阶段发现影响前序结论时，回写前序报告并在 R2 交叉复核统一，不推翻重来。
- 每阶段开始前把该阶段产出文件建好骨架；**阶段边界快检**：每阶段结束时重跑 `git status --porcelain=v1 -uall`，与 A1 初始状态 + 本阶段按产出文件映射表预期新增的文件比对，出现任何预期外条目 → §13.6 事故规程；结束前自查「该阶段清单 100% 覆盖」。
- 发现**随时**登记入 `docs/audit/90-findings-register.md`（格式见 §14.2），不留到最后补记。
- Phase B/C/D 中需要通读的大文件（见各阶段清单）必须**全文通读**，禁止只读 grep 命中行。

---

## 4. Phase A：盘点校准（一切结论的地基）

**目的**：建立审计时点的一手事实与**冻结基线**。本方案 §1 的所有基线数字在此阶段重测。

### A1 环境快照与冻结（本阶段第一动作，后续一切引用的锚点）

**第一步：建立本轮唯一运行目录 `<RUN_DIR>`**（原子创建规则：用**不带 `-p` 的 `mkdir`** 占位——候选已存在/被占用时 mkdir 失败，循环继续，杜绝复用历史目录；**不丢弃 stderr**，候选冲突属预期循环分支，其他失败在耗尽候选后进入不可用分支）：

```bash
RUN_DIR=""; RUN_DIR_AVAILABLE=0
for ROUND in 1 2 3; do
  BASE="/tmp/opencode/audit-$(date +%Y%m%d-%H%M%S)"
  for SFX in "" -b -c -d -e -f -g -h; do
    CAND="${BASE}${SFX}"
    if mkdir "$CAND"; then RUN_DIR="$CAND"; RUN_DIR_AVAILABLE=1; break 2; fi  # 失败（含已存在）→ 尝试下一候选；退出码按命令记录规范留痕
  done
  sleep 61   # 整轮候选全冲突（几乎不可能）→ 换新时间戳再试，共 3 轮
done
if [ "$RUN_DIR_AVAILABLE" = 1 ]; then
  mkdir -p "$RUN_DIR"/{contract-frozen,probe,incident,npm-cache,backup}
fi
```

**RUN_DIR 可用性全局守卫（凌驾于本方案所有后续 RUN_DIR 使用点）**：`RUN_DIR_AVAILABLE=0` 时，**禁止执行任何形如 `"$RUN_DIR/..."` 的读写**（此时 `$RUN_DIR` 为空串，此类路径会退化为根目录绝对路径，属严重事故）。受影响项逐一降级并在 10-inventory.md 登记：① A1 第二/三/四步（内容指纹清单、契约冻结副本、隔离副本）→ 对应基线记【无法验证-无法建立运行目录】；② A2 的 `wc-all.txt` → 输出改为直接呈现于报告正文（不落盘）；③ A3 全部动态命令 → 记【无法验证】；④ §2.3 线上探测 → **全部跳过**（原始响应无处暂存，禁止为绕过脱敏护栏而改存别处），记【无法验证-无法建立运行目录】；⑤ R4 第 1 条的内容清单 diff → 降级为仅 `git status --porcelain=v1 -uall` 比对；⑥ §13.6 事故证据复制 → 见该节的不可用兜底。静态审计（读代码/grep/通读/git 只读）与 `docs/audit/` 报告写入**不依赖 RUN_DIR，照常进行**。

**第二步：webui 冻结（内容级指纹，R4 比对基准；前置：RUN_DIR_AVAILABLE=1，否则按全局守卫降级）**：

```bash
WEBUI_HEAD="$(git -C /home/mar/personal_projects/oc-webui rev-parse HEAD)"  # 记录为 shell 变量并写入 10-inventory.md（即 <webui-HEAD>）
git -C /home/mar/personal_projects/oc-webui describe --tags --always 2>&1
git -C /home/mar/personal_projects/oc-webui status --porcelain=v1 -uall  # 完整初始状态（含 docs/audit/ 全部未跟踪文件逐个列出，原样记录，不得清理）
# 内容指纹清单：tracked + untracked 全部文件（排除 .git/node_modules），逐文件 相对路径+内容SHA-256
cd /home/mar/personal_projects/oc-webui && \
  { git ls-files; git ls-files --others --exclude-standard; } | sort -u | \
  while read -r f; do [ -f "$f" ] && sha256sum "$f"; done > "$RUN_DIR/webui-baseline.sha256" && cd - >/dev/null
sha256sum "$RUN_DIR/webui-baseline.sha256"    # 清单文件本身的指纹（快速比对用）
node --version; npm --version
```

**第三步：契约冻结（拷入 `<RUN_DIR>/contract-frozen/`，内容指纹；前置：RUN_DIR_AVAILABLE=1，否则契约引文改为引用 oc-slimapi 仓只读原文+`<contract-HEAD>` 标识，并记降级说明）**：

```bash
git -C /home/mar/personal_projects/oc-slimapi rev-parse HEAD        # 契约仓冻结 commit（下称 <contract-HEAD>）
git -C /home/mar/personal_projects/oc-slimapi describe --tags --always 2>&1
cp /home/mar/personal_projects/oc-slimapi/docs/specs/{v4-contract.md,v3-contract.md,v2-contract.md,INTERFACE_MAP.md,CLIENT_CHANGES.md} "$RUN_DIR/contract-frozen/"
sha256sum "$RUN_DIR/contract-frozen/"*.md     # 契约内容指纹（若 oc-slimapi 非 git 仓，以此指纹为冻结标识）
```

**第四步：隔离执行副本（动态命令唯一运行区，复制后必须验证；前置：RUN_DIR_AVAILABLE=1，否则跳过本步并按全局守卫降级）**：

```bash
du -sm /home/mar/personal_projects/oc-webui/node_modules   # 记录体积
df -Pm /tmp/opencode | tail -1                             # 可用空间
cp -a /home/mar/personal_projects/oc-webui "$RUN_DIR/webui-run"  # 全量副本（含 node_modules 与 .git）

# 副本验证函数（四项全过返回 0；比较对象是变量 "$WEBUI_HEAD"，不是字面量）
verify_copy() {
  test -f "$RUN_DIR/webui-run/package.json" \
    && [ "$(git -C "$RUN_DIR/webui-run" rev-parse HEAD)" = "$WEBUI_HEAD" ] \
    && diff -q /home/mar/personal_projects/oc-webui/package.json "$RUN_DIR/webui-run/package.json" >/dev/null \
    && cmp -s "$RUN_DIR/webui-baseline.sha256" \
        <(cd "$RUN_DIR/webui-run" && { git ls-files; git ls-files --others --exclude-standard; } | sort -u \
          | while read -r f; do [ -f "$f" ] && sha256sum "$f"; done)
}
# 初次验证；失败 → 单次重试（删除范围由前缀断言严格限定在 $RUN_DIR/webui-run 内，绝不触碰真实仓库）：
if ! verify_copy; then
  case "$RUN_DIR" in /tmp/opencode/audit-*) rm -rf "$RUN_DIR/webui-run" \
    && cp -a /home/mar/personal_projects/oc-webui "$RUN_DIR/webui-run" \
    && verify_copy ;; # 复验；再失败则下方判定生效
  esac
fi
# 复验仍失败（或前缀断言不匹配）→ 副本基线全部记【无法验证-副本校验失败】，走静态路线（不阻塞其余审计）
```

**第五步：建立「产出文件映射表」**——`10-inventory.md` 顶部固定一张表：§14.1 清单文件名 → 本轮实际文件名（默认同名；冲突时按 §0.1 create-only 规则定 `<名>-2.<ext>` 并登记）。后续全部引用与 R5 验收以该表为准。

**空间规则（确定性）**：若 `/tmp/opencode` 可用 MB < node_modules MB × 1.5 + 2048，则**不建立副本**，全部动态命令基线（A3 的 test/build/audit）标【无法验证-磁盘空间不足】，审计继续走静态路线；不得改用其他目录（HOME/仓库内均禁止写）。

**冻结语义**：此后全部报告中的 `文件:行号` 引用、全部矩阵结论，均基于 `<webui-HEAD>`（即 `$WEBUI_HEAD`）与契约冻结副本，**不切换基准**。审计期间的变化处置按对象区分：**真实 oc-webui 仓库**出现产出文件映射表之外的任何变化（R4/阶段边界快检发现）→ 一律进入 §13.6 事故规程（审计只读性失败），**不得**降级为普通观察；**外部参照仓**（oc-slimapi、opencode-src）在冻结副本已建立的前提下发生变化 → 不影响基准，记台账 P3 观察「环境漂移」。

### A2 规模与结构盘点（重测，全部在真实仓库只读执行）

```bash
# RUN_DIR_AVAILABLE=1 时：
cd /home/mar/personal_projects/oc-webui && find src tests -name '*.ts' -o -name '*.vue' | xargs wc -l | sort -rn > "$RUN_DIR/wc-all.txt" && cd - >/dev/null
# RUN_DIR_AVAILABLE=0 时：不落盘，wc 输出直接摘录进 10-inventory.md（全局守卫）
```

必产出表格：
1. 全部源文件行数排行（含测试文件，标注 [test]）。
2. `src/` 目录树（到文件级，带行数）。
3. `docs/` 文件清单+行数。
4. `src/api/endpoints.ts` 导出符号全清单（函数/常量/类型，逐个列出）。
5. `src/api/protocol.ts` 导出类型/常量全清单。
6. 与 §1.1/§1.2 基线的差异表（行数漂移>5% 或新增/删除文件）。

### A3 基线校验命令（**只在隔离副本执行**）

前置：先把 `package.json` 的 `scripts` 段原文摘录进 `evidence/command-log.md`（执行前记录脚本内容，确认无安装/发布等意外副作用；若脚本含 `npm install`/`npx <未装包>`/publish 类命令，则**不执行该脚本**，记【无法验证-脚本含禁止操作】）。

```bash
# 以下均在 workdir=$RUN_DIR/webui-run，env npm_config_cache=$RUN_DIR/npm-cache，均以 timeout 包装
timeout 1800 ./node_modules/.bin/vitest run --reporter=basic   # 等效 npm test（超时=退出码124）
timeout 900 npm run build                                      # vue-tsc -b && vite build（产物只落副本内，合法）
timeout 300 npm audit --omit=dev                               # 只读注册表查询，只记录不修复
timeout 300 npm audit                                          # 含 dev，同上
```

**命令记录规范（每条必记，写入 `docs/audit/evidence/command-log.md`）**：时间戳 / 工作目录 / 完整命令行 / 退出码 / 耗时 / 是否超时 / 输出关键摘录（≤40 行，含敏感数据时先按 §2.3 脱敏）。禁止任何 `|| true` / 丢弃 stderr 的写法。

失败处理：test/build 失败 → 完整记录错误输出到 `docs/audit/evidence/baseline-failures.md`，**不修复**；失败本身按 §0.3 影响定级登记发现（构建损坏且排除环境因素=发布阻断→P0 候选；需在副本中二次复跑确认非偶发）。

### A4 关键词全域扫描（建立残留总台账）

对以下关键词做全仓扫描（含 src/tests/docs/README/CHANGELOG；`.git` 除外），**逐条命中**登记分类（运行时路径/测试/类型定义/注释/常量名/文档），落入 `docs/audit/evidence/keyword-hits.md`：

```
v3、v=3、V3_、v2、V2、v4、V4_、legacy、Legacy、透传、passthrough、fallback、
deprecated、@deprecated、TODO、FIXME、HACK、XXX、wireVersion、selectedWireVersion、
ApiMode、unsupported_version、version_required、version_incompatible、
thin_route_not_found、directory_retired、invalid_cursor、auxiliary_unavailable、
method_not_applicable、provider_upstream、provider_projection、tokens_stream_retired、
resync、epoch、Last-Event-ID、ETag、If-None-Match、304、readiness、satisfied、required、
capabilities、changed、degraded、partial
```

分类规则示例：`V3_ENVELOPE` 命中=「常量名」；protocol.ts 注释里的 v3=「注释」；测试标题里的 v3=「测试」。此台账是 B1/B2/C5 的直接输入。

### A5 完成判据

10-inventory.md 含：冻结快照块（`<webui-HEAD>`/`<contract-HEAD>`/内容指纹清单路径/初始 status -uall/`<RUN_DIR>` 路径与副本四项验证结果/产出文件映射表）、全部表格、基线差异表、test/build/audit 结果（含退出码）、关键词台账。**未达标不得进入 Phase B。**

---

## 5. Phase B：协议与契约审计（核心阶段）

前置：完成 §2.2 契约精读，`evidence/contract-notes.md` 就绪（含从 v3-contract.md 提取的「v3 能力清单」——按资源/端点/特性列出 v3 提供的全部功能面；每条注明契约冻结版本标识）。

### B1 v3 协议可淘汰性审计

**命题**：前端是否已完全不依赖 v3；哪些残留需要处置才能宣称「前端 v3-clean」。

方法（在 A4 台账基础上）：
1. **运行时路径核验**：证明不存在任何能发出非 v4 请求的运行时代码路径。逐一检查：`wireVersionParam()`、`withWireParam()`、`modeGet/modeWrite/modePost/qpGet`、SSE URL 构造（connect.ts、useTokenStream streamUrl）、health/probeEndpoints、`fileUrl()`——确认全部恒 `?v=4`；再反查 `apiRequest()/apiGet()`（client.ts）的全部调用方（疑点 S5 的彻底解法：列出每个调用方并判定其是否会绕过版本参数）。
2. **常量与命名残留定性**：`V3_QUERY`、`V3_ENVELOPE`、`VERSIONS_FIELDS` 等——逐个判定「改名即可」vs「确实承载 v3 语义需删除」。给出建议新名（如 `PAGING_ENVELOPE`、`COMMON_QUERY_KEYS`）。
3. **类型残留定性**：`LegacyContent`（注释引用 v3-contract §10.a）、`LegacyEntry`、`PromptInput` 别名、`DigestPayload`（注释称 v2 契约）——判定每个是「仍契约必需的透传」还是「可更名/可删除」。
4. **防御代码定性**：`normalizeStatusMap()` envelope 防御分支、`foldStatusEntries()` 双形态折叠、`pickErrorPayload()` 嵌套防御、`RESERVED_HEADER_NAMES` 含 `x-opencode-directory`（安全防御，预期结论=有意决策·保留）。
5. **测试残留**：S1（wire=2 mock）及 A4 台账中全部测试类命中——判定是否误导性 fixture。
6. **文档残留**：README 双模描述、docs 内 v3 叙述（归属 Phase G 深挖，此处只登记协议相关）。

产出 `docs/audit/20-v3-retirement.md`：
- 残留全量台账（列：位置 / 类别 / 现状 / 结论〔§0.2 两轴〕/ 处置建议〔删除|改名|保留|待裁决〕/ 依据 / 风险等级）。
- 「前端 v3-clean 宣言」结论：给出能/不能宣称的理由，以及达到 clean 的最小变更集（只建议，不实施）。

### B2 legacy / 透传遗留审计

**命题**：所有「透传」构件是否 (i) 契约要求的现行透传，(ii) 防御性死代码，(iii) 命名误导的通用构件。

方法：
1. 通读 `protocol.ts` 全文，列出全部含索引签名（`[key: string]: unknown`）的接口，逐个判定：该宽松性是契约要求（sidecar 透传上游未知字段）还是类型懒惰（丢失类型安全）。重点：`SessionSkeleton`、`LegacyContent`、`ExpandRef`。
2. 通读 `endpoints.ts` 中所有 `as`/类型断言、`unknown` 中转、运行时字段解析（`applyV4TokenColumns()` 等），判定契约符合性与类型安全性的平衡是否合理。
3. 「透传」注释全量清单（A4 台账）逐条定性。
4. 对照契约 §13：单查 parity 的 canonical 形状（五平铺 tokens 列/project/parentID/projectID/partial/degraded）前端类型是否精确建模，还是靠索引签名+运行时解析回避（S10 关联）。

产出 `docs/audit/21-legacy-passthrough.md`：透传/遗留构件全量定性表 + 类型安全改进建议（含每项建议的具体形状示例）。

### B3 v4 全面取代 v3 验证（功能面覆盖矩阵）

**命题**：v3 曾提供的每个功能面，v4 路径均有等价或更强实现，无退化。

方法：从 `evidence/contract-notes.md` 的 v3 能力清单逐项建矩阵，每行验证：
- v3 能力 → v4 对应 → 前端实现位置（file:line）→ 结论〔等价|增强|退化|缺失|v3 独有且契约已声明废弃，映射到 §0.2 结论轴+严重度〕→ 证据。

必查功能面（至少）：
1. 全局会话列表与翻页（v3 `directory+roots=true` vs v4 `parent=none`+keyset cursor；v3 limit 域 1000 vs v4 500——前端 limit 用值是否适配）。
2. 消息获取/增量（digest+watermark+304 对账）。
3. expand fragment 展开（v3.1.0 类别；v4 探测键问题 S12）。
4. token 流（v4 独立 `/events` token lane vs v3 时代 `tokens=1` 已 400）。
5. q/p 跨目录聚合（v4 qpImmediateFull 能力键的消费）。
6. providers（v3 raw 透传含明文 vs v4 投影——前端是否已完全按投影建模、是否残留对 raw 字段（key/env）的引用）。
7. 写路径全族：create/prompt/abort/rename/archive/delete、question reply/reject、permission reply——逐一对照 v3 等效物与 §16 POST 等效族（S11 关联：opt-in 门控行为）。
8. 会话树/子会话（getChildren、parent 参数矩阵）。
9. 文件内容（fileUrl/getFileContent 与 D9 屏蔽的关系——FilesTab 是否已上线、若已上线 D9 是否已解除，查 DEPLOYMENT.md mount 清单与代码实际调用）。
10. SSE 重放/resync（四 reason 的前端处理路径逐一验证）。
11. ETag/304（etagCache epoch 双 CAS 的现行状态；契约 §15 representation.vary.v4 的 ETag 支持前端是否已消费）。

产出 `docs/audit/22-v4-completeness.md`：功能面覆盖矩阵（≥60 行）+ 退化/缺失项清单（有则定级）。

### B4 契约符合性矩阵（逐节）

**命题**：前端对契约每条规范性语句的实现状态。

从 `contract-notes.md` 中把 v4-contract.md 以下各节的规范性语句编号抽出（预计 80-120 条），逐条按 **§0.2 两轴 + §0.3 严重度**判定（结论限：符合/偏差/无法验证/不适用/有意决策）：

| 契约节 | 必查要点（最低集） |
|---|---|
| §0/§2 | 客户端不自动回退 v3；无 v/非法处理由 sidecar 负责（前端不重复实现即符合） |
| §3.1 | versions 载荷消费：`current/available/capabilities["4"]` 四键；**expand 探测读 `capabilities["3"].expand`**（S12）；versions 字段校验 |
| §3.3 | **readiness 十项全集 U 前端是否同步**（修订二过渡：只识 9 项会把第 10 项当未知 ID）；opt-in 公式 `optIn(F)=localFlag&&(4∈available)&&(F∈satisfied)` 的实现位置与正确性；**discovery contradiction 七条件**的前端分类实现（S11——若未实现，判定为偏差并按协议影响定级：契约要求「客户端不得使用修订面语义+上报运维」，前端是否至少做到了不用）；蕴含 post-actions⇒boundary |
| §4 | sessions 参数矩阵序列化（archived omit/only/all、parent、search 字面子串、cursor keyset、limit 1..500）；72 格降级矩阵中前端可遇分支的 degraded/503/Retry-After 处理 |
| §5.2 | directory 语义：仅全局列表退役；其余路由 query 单值消费；前端不得再发 directory header（RESERVED_HEADER_NAMES 防御方向验证） |
| §7 | SSE：id 语法 g:/t: 前缀解析；meta 首帧字段序消费；Last-Event-ID 由 EventSource 原生处理时的重连语义；resync 四 reason 前端处理路径；`tokens=1` 已 400（前端不得再发）；v4 无 welcome 帧（前端不得依赖 server.connected） |
| §7.5 | digest status 恒字符串；lastError sticky 语义消费；**周期对账必选**（S13）；digest changed 可忽略字段（S14：前端是否已消费/正确忽略） |
| §12 | providers 投影：两键顶层、ModelEntry 形状、limit 可选建模；错误三带 502/413/503 的 errorCopy 映射；REP_VERSION/ETag 语义 |
| §13 | 单查响应=裸对象（前端解析不得按 envelope）；字段真值表（null 三态、partial、degraded）消费；envelope degraded required 布尔（S10）；project join 三不变量的容错 |
| §16 | POST 等效族 opt-in（sessionPostActionsEnabled 逻辑对照 opt-in 公式）；405 过渡处理；archive 缺省实体的客户端行为（前端 POST archive 是否发空体让服务端合成时间戳——契约语义核对） |
| §17 | non-goals——按 §1.5 第 2 条语义检查：前端是否**依赖** sidecar 被排除的能力（是→「对不存在能力的依赖」上报）；前端本地实现/展示不因 §17 本身构成偏差 |

每条判定附：契约原文摘录（≤2 行，注明冻结版本）→ 实现位置（file:line）→ 结论（两轴）→ 严重度 → 证据命令/引文。

产出 `docs/audit/23-contract-conformance.md`（含符合率统计：按节小计+总计；偏差项按严重度分列）。

### B5 错误处理与 fail-closed 审计

1. 全部错误码（A4 台账）→ 前端处理路径 → 用户可见文案（errorCopy.ts）三列对照表；找出**无文案映射**的错误码（用户会看到裸 code 的路径）。
2. `withRetry()`（client.ts）重试语义：哪些错误码重试、退避策略、与契约 503+Retry-After:30 的配合（是否尊重 Retry-After）。
3. 协商失败链：`unsupported_version`/`version_required`/`version_incompatible` → MainShell Phase（mode-failed/gate-failed）→ 用户看到的恢复指引文案是否可操作（如「请升级 sidecar 至 ≥4.0」）。
4. S6 定性（thin_route_not_found 文案语义）。
5. SSE 断连/重连的 error copy；token 流 error 态的展示。

产出并入 `docs/audit/24-errors-failclosed.md`。

### B6 协商层与启动链深审

1. `detectApiMode()` 缓存语义：失败不缓存可重试——验证实现与注释一致；模块级缓存导致的中途升级窗口（已知权衡，结论预期=有意决策，标 P3 并注明 HANDOFF 出处）。
2. 启动链顺序与失败短路（MainShell runStartup）：每一步失败进入哪个 Phase、是否有可能卡在中间态（状态机完备性联审，与 C2 联动）。
3. `checkVersionGate()`（health.ts）区间比较逻辑的边界值正确性（min/max 含否）。
4. `probeEndpoints()` 5 端点探测失败后的降级行为（哪些功能静默缺失、是否有用户提示）。

产出并入 `24-errors-failclosed.md` 第 2 节。

---

## 6. Phase C：代码质量审计

### C1 上帝文件深审（通读制）

**必须全文通读**（非抽样）：`endpoints.ts`、`MainShell.vue`、`ChatView.vue`、`useMessages.ts`、`useRecentSessions.ts`、`useTokenStream.ts`、`ChatComposer.vue`、`client.ts`、`protocol.ts`、`health.ts`、`renderer.ts`、`useSessionList.ts`、`ChatMessageList.vue`、`ContextTab.vue`、`LinkedProjectsSection.vue`、`RecentSessionsSection.vue`、`FilePreview.vue`。

对每个 >400 行文件产出「职责清单」：列出其承担的独立关注点（每个关注点给起止行号证据），计算内聚评分（关注点数 + 关注点间耦合叙述）。对关注点数 ≥5 的文件给出**具体拆分方案**（目标文件名/职责边界/导出接口/迁移顺序/测试跟随策略），标注风险与不变量（如 MainShell 的启动链时序、useMessages 的 digest 合并语义）。方案为建议，不实施。

特别要求：
- `endpoints.ts`：按域（versions/sessions/messages/files/qp/catalogs/misc）给出拆分蓝图 + 内部依赖图（协商层被哪些端点依赖）。
- `MainShell.vue`：至少识别启动链、SSE 生命周期、会话选择、卡片交互、对话框协调、拖拽、右键菜单、toast 三组（exp-2 建议线索：useStartupChain/useSessionSelection/useCardActions/useDialogCoordinator）各自的提取方案；明确哪些状态必须留在壳层。
- `useSessionList` vs `useRecentSessions` 双列表 store：定量证明重叠（逐函数对照），给出合并/退役路径或保留理由。

### C2 状态机审计

1. 枚举全仓全部字符串字面量联合类型状态机（已知线索：MainShell Phase 6 态、TokenStreamStatus 4 态、SseConnectionStatus 3 态、ToolCard status 4 态、ToastVariant 4 态、隐式 directoriesState——用 `type X = '...' | ...` 全量扫描补全）。
2. 每个状态机产出：状态全集 / 转移边全集（代码证据）/ 可达性分析（有无不可达态、有无缺出边） / 非法转换防护（是否有 assert/守卫） / 并发竞争点（异步回调晚到导致的非法转换，如 SSE 重连 vs 组件卸载）。
3. 生命周期竞态专项：EventSource 清理（onUnmounted 是否 close）、token 流重连退避计时器清理、60s 对账 timer 的启停与组件卸载、etagCache 与请求 in-flight 的竞态。
4. 派生状态一致性：Phase=ready 后各子状态（SSE connected、列表 loaded、catalogs TTL）的组合空间是否有非法组合未处理。

### C3 模块化与依赖审计

```bash
grep -rn "^import\|from '" src --include='*.ts' --include='*.vue' | grep -v '\.test\.'
```

产出：
1. 分层规则验证：`api ← composables ← components ← views` 单向性；violation 清单（如 components 直接 import api 层、api 层 import vue 等）。
2. composables 相互依赖图（已知线索：仅共享 sidDirectoryCache/skeletonFetchCache 两纯缓存——验证并画图）。
3. 组件树 + props 下传深度（MainShell→Pane→Section 链上最长的 props 链；drilling 严重度评估——注意零依赖约束下 provide/inject 是允许的改进方向）。
4. 循环依赖检测（含 type-only 循环）。
5. `src/chat/blocks.ts`、`src/markdown/`、`src/sse/`、`src/utils/` 各自的边界纯净度（是否被越层使用）。

### C4 冗余审计

1. 组件相似对逐对审查（已知线索）：QuestionCard/PermissionCard（可抽 PendingCardBase）；RenameDialog/StopConfirmDialog/SessionConfirmDialog/FolderPickerDialog（可共享 DialogShell——注意 design-audit P1 已记录四模态不统一，此处给结构方案并互引）；UserMessageRow/AssistantMessageRow（对称合理性判定）。
2. 重复逻辑扫描：剪贴板双实现（utils/clipboard.ts vs markdown/codeCopy.ts）、时间格式化、字符串截断、错误 toast 模式、确认对话框流程。
3. 死代码扫描：对 endpoints.ts/protocol.ts 每个导出反查全仓引用（含测试），零引用导出清单（区分「公共 API 有意导出」vs「死导出」）。
4. 常量/文案重复：同一文案多处硬编码、同一魔法数多处出现。

### C5 命名与注释时效审计

以 A4 关键词台账为输入：
1. 全部含 v2/v3 字样的**注释**逐条判定：仍准确 / 过时需改写（S3/S4 及全部同类）。
2. 全部含 v2/v3 字样的**标识符**（S2 及同类）：语义误导向清单。
3. TODO/FIXME/HACK 全量清单 + git blame 定龄 + 是否仍相关。
4. 中英文混排注释的一致性抽查（协议/契约术语是否统一，如「门闩/门控/gate」混用）。

产出：`docs/audit/30-code-quality-godfiles.md`（C1）、`31-state-machines.md`（C2）、`32-modularity.md`（C3）、`33-redundancy.md`（C4）、`34-naming-comments.md`（C5）。

---

## 7. Phase D：安全审计

1. **markdown 四层防线验证**（renderer.ts 通读）：L1 markdown-it `html:false` 配置；L2 image 三形态禁用；L3 `validateLink` 白名单 + dot-segment 拒绝；L4 DOMPurify 配置（FORBID_TAGS img/picture/source、FORBID_ATTR src/srcset）。逐层给出代码证据；尝试构造 5 个绕过用例做**静态推演**（不引入新依赖、不写 PoC 文件到源码区；推演写入报告：输入→各层行为→结论）。重点检查 `javascript:`/`data:`/`vbscript:`、unicode 归一化、嵌套 markdown、shiki style 注入（isSafeShikiStyle 白名单）。
2. **v-html 污染追踪**：全量 `grep -rn 'v-html' src`；每个绑定点回溯数据流到 `renderMarkdown()` 或 DOMPurify 出口；任何一个未经净化直达 v-html 的路径=P0 候选（按 §0.3 定级）。已知五处（StreamingText/FrameworkNoticeCard/UserMessageRow/AssistantMessageRow/ChatView 事件委托）全量复核。
3. **URL 注入面**：fileUrl/parseFileContentHref（endpoints.ts 线索 :1482/:1553）双 encode 验证；`window.open`/`target=_blank` 的 rel=noopener；路由 hash 注入（location.hash 被消费的位置）。
4. **postMessage/外部通信面**：grep postMessage/addEventListener('message')——应为零，非零则逐点审。
5. **存储面**：localStorage/sessionStorage/indexedDB 全量使用点与数据敏感性。
6. **敏感信息泄漏**：全仓 grep token/key/secret/password 模式（排除类型定义与文档叙述）；console.log/print 残留是否泄漏数据结构。
7. **依赖链**：npm audit 结果解读（A3 已采，含退出码）；`package.json` 版本区间（^ 宽松度）风险评估；锁文件存在性。
8. **CSP/部署面**：index.html meta、vite.config、DEPLOYMENT.md 的安全配置互检（tailscale serve 语境下的合理基线）。
9. **错误信息注入**：后端 error message（可能含不可信内容）被渲染进 DOM 的路径是否全部经文本插值（{{ }}）而非 v-html。

产出 `docs/audit/40-security.md`：防线矩阵 + 发现清单。

---

## 8. Phase E：性能与流量审计

1. **周期对账（契约必选）验证**（S13）：定位 60s 消息 304 对账 timer 的现行实现（useMessages，线索 :191-253）；v4-only 重构是否保留；触发条件是否仍限定「当前打开会话」；v3-traffic-plan 的定时器白名单（当前会话对账+UI 时钟，禁新增 status 轮询）是否仍被遵守——全仓 setInterval/setTimeout 轮询类全量盘点。
2. **digest 消费链**（S14/S15）：digest `changed` 字段当前是否消费（线索称 useRecentSessions :716-723 疑似已消费——以冻结快照一手核实为准）；onDigest global-first + 5s trailing 合并是否仍按 v4-adoption-plan 实现；双消费方（useRecentSessions/useMessages）节流收敛现状定量描述（各自触发条件与最坏请求率）。
3. **SSE 连接策略**：控制流+token 流双连接的建立/复用/退避；同 epoch 重连零全量 resync 验证；EventSource 并发上限与页面生命周期。
4. **缓存层**：etagCache epoch 双 CAS、sidDirectoryCache、skeletonFetchCache（LRU 容量/淘汰策略）、catalog 300s TTL——各缓存的失效正确性与陈旧窗口后果。
5. **首屏与包体**：以隔离副本 `npm run build` 的 dist 产物为准（vendor 分块、shiki 体积占比、markdown-it/dompurify）；动态 import 是否为零（单路由全量已知【有意决策·E3】，但记录实测体积供未来决策）。
6. **渲染性能**：ChatMessageList 分组/锚定算法复杂度、长会话（千条消息）下的列表策略（有无虚拟化——483 行组件通读判定）、StreamingText 高频更新路径（缓冲合并策略）。

产出 `docs/audit/70-performance-traffic.md`。

---

## 9. Phase F：测试与可验证性审计（只用一手证据）

1. **真实覆盖盘点**：glob 全部 `*.test.ts`，与全部源文件（含 .vue）做双向对照矩阵：每源文件→对应测试文件（行数、用例数 `it(`/`test(` 计数）；每测试文件→被测对象。修正一切二手结论（含 §1.2 的「已证伪警示」——逐个给出最终真值）。
2. **大文件覆盖深度**：对 endpoints/MainShell/ChatView/useMessages/useRecentSessions 五组，抽样 10 个用例判定断言质量（精确断言 vs 快照/存在性断言）；统计 mock 密度（vi.mock 数量/文件）与 mock 失真风险（mock 形状与契约类型的偏移——重点抽查 S1 类 mock）。
3. **契约 fixture 覆盖**：providers v4 fixture、72 格降级矩阵、resync 四 reason、§13 字段真值表、§16 POST 族——各有多少测试用例对应；缺口清单。
4. **tests/ 目录两文件**（visual-contract/batch-c-motion-contract）的有效性评估（纯静态扫描测试的价值定位与盲区）。
5. **未测行为清单**：C1/C2 中发现的复杂逻辑（状态机边、竞态点、缓存失效）中无测试覆盖者，逐条列出并给出建议用例描述（不实施）。
6. **测试基建**：vitest 配置（环境、setup、coverage 未开启的后果）；`npm test` 稳定性（隔离副本中重跑对比 flaky；每次运行均记录退出码与耗时）。

产出 `docs/audit/50-testing.md`。

---

## 10. Phase G：文档与元信息时效审计

对每个 docs/*.md + README + CHANGELOG 产出「时效判定表」：文档声明 → 现实 → 偏差 → 影响面（误导维护者的具体场景）→ 建议修法。全部按 §0.2 两轴判定。

必查清单（含但不限于）：
1. README：双模协议描述（已过时候选）、659 tests 数字、功能清单与 4.5.1 现实、composables 清单。
2. HANDOFF：D1-D12 逐条与代码现实对照（决策仍成立/已被推翻/已完成可归档）；遗留待办四项的现状核实。
3. v4-only-plan / v4-adoption-plan / v4-pending：三份计划文档中「计划态」与「已执行态」的标注是否更新；sidecar 版本引用（4.2.0 vs 契约冻结版 v4.4.0）；readiness 9 项 vs 10 项（S17）；§六流量收敛三方向现状；§七不做清单仍有效。
4. redesign-plan / design-audit / wave2-plan / mvp/m3/m4/m7：历史计划文档的归档价值判定（建议标记 ARCHIVED 的清单）；design-audit P0/P1 项在 4.2.0→4.5.1 演进中已修复多少（逐项对照代码验证——如 --vp-* 变量是否仍在 PermissionCard/QuestionCard、focus-within 是否已加、模态 z-index 语义化进展）。
5. CHANGELOG：4.2.0-4.5.1 各条目与代码/测试的可对应性抽查（每版本抽 2 条验证存在证据）。
6. DEPLOYMENT：mount 清单（5 mount 无 /file）与代码 fileUrl 的现实关系；FilesTab 类功能存在性核对。

产出 `docs/audit/60-docs-freshness.md`。

---

## 11. Phase H：自由探索（有边界、无疑问、只记录）

以下方向按序执行；每个方向产出「发现列表」（同样入台账，按 §0.3 **正常定级**——低影响者自然落 P3，高影响者如实上调）；**禁止**把开放性观察写成问题——只有找到实据才升级为发现：

1. **git 考古**：`git log --stat` 扫 466d45e（v4-only 大迁移）之后所有提交——逐提交核对「提交信息声称的事」与 diff 实际做的事是否一致（夸大/遗漏）；找出迁移中疑似漏删文件（diff 中 deleted 但有同名残留）。
2. **异步正确性**：全仓 `async` 函数中无 `try/catch` 且返回 Promise 被异步调用（未 await、未 catch）的点（unhandled rejection 风险清单）；`Promise.all` 部分失败语义审查。
3. **abort 语义**：abortSession 后在途请求/流的状态清理完整性；用户连点 send/stop 的竞态。
4. **魔法数清单**：全仓裸数字字面量（超参：timeout ms、容量、阈值）集中清单与命名化建议。
5. **可访问性快扫**（仅记录，零依赖约束下可修项）：键盘可达（Tab 顺序、focus 陷阱）、aria 属性使用密度、对比度（design-audit 已有基线，互引即可）。
6. **错误文案一致性**：errorCopy 全量文案的语气/术语一致性；中英混杂点（HANDOFF 已知英文内部串——核实现状）。
7. **i18n/时区/格式化**：时间格式化统一性、相对时间计算、大数（tokens）格式化。
8. **构建配置**：tsconfig strict 链、vite 分包配置、vue-tsc 类型检查盲区（skip 检查的文件类）。
9. **任何值得记录的疑异**：审计中遇到的所有「直觉异常」都登记（附位置与直觉来源），供人工复审——但不得展开无边际调查（单条观察调查成本上限：3 次命令）。

产出 `docs/audit/80-free-exploration.md`。

---

## 12. Phase R：复核与汇总（强制，不可跳过）

### R1 二次取证复核

- 全部 **P0 与 P1** 发现：**每条**必须由第二条独立证据链复证（不同命令 / 不同文件 / 独立推导路径），记录于台账「复核」字段。**严重度与证据充分度解耦**：无法获得第二链时，严重度**保持不变**（按 §0.3 影响定级），证据状态置「待复核」；仅当第二链复证**推翻**初步证据时才修正结论/严重度本身；若证据不足以支撑结论成立，则结论改【无法验证】并填原因。REPORT.md 中单列「高影响待复核项」清单（P0/P1 且证据状态=待复核者），供人工优先裁决。
- 全部 **P2**：按 ⌈N×20%⌉（至少 5 条，不足 5 全查）抽样复核证据引文与 file:line 在冻结快照仍成立。
- 全部结论=**偏差**的条目：必须同时含契约/文档原文摘录与代码摘录，缺一侧降级为【无法验证】并填原因。

### R2 一致性交叉复核（机械对账，非抽样）

- **全量 ID 对账**：每份阶段报告的「发现索引」中的 F 编号 ⊆ 台账；台账中每条被 ≥1 份报告引用或标注「独立发现」。
- B 阶段与 C5 的注释类发现不得重复计数（同一注释只在一个主位置登记，另一处互引）；发现疑似重复时在「关联」字段互链，REPORT 只计主条。
- B3 功能矩阵与 B4 契约矩阵的同一事实结论必须一致（矛盾处以证据充分者为准并修正另一处）。
- Phase G 对 design-audit P0/P1 的「已修复」判定必须与 Phase D/C 的代码证据一致。
- 严重度计数一致性：台账按严重度×类别计数 == REPORT.md 汇总表（机械重算）。

### R3 护栏过滤复核

全部发现逐条对照 §1.5 护栏清单；命中护栏的改判「有意决策」并注明出处，**同时**完成护栏前提有效性评估（决策前提是否仍成立 / 实现是否超出决策范围 / 影响是否扩大 / 文档与行为是否冲突——任一否决则保留原发现并在复核字段记录评估过程）。

### R4 基线与完整性复核

1. 重算 A1 的内容指纹清单（同命令重建 tracked+untracked 全文件的 `相对路径+内容SHA-256` 清单），与 `$RUN_DIR/webui-baseline.sha256` **逐行 diff**；并重跑 `git status --porcelain=v1 -uall` 与初始状态比对（RUN_DIR_AVAILABLE=0 时无基线清单，第 1 条降级为仅 status -uall 比对，按全局守卫登记）。允许差异 ⊆ {产出文件映射表中登记的本轮新增报告文件}；出现任何其他差异（含既存文件内容变化、预期外新增/删除）→ 立即走 §13.6 事故规程。
2. 在隔离副本重跑 `npm test` 与 `npm run build` 各一次（同 A3 超时包装），与 A3 结果比对（应一致；不一致则调查副本环境漂移并记录，真实仓库不受影响）。

### R5 终稿汇编与机械化验收

1. `docs/audit/REPORT.md`（执行摘要，面向人类决策者）：审计范围与冻结基线（`<webui-HEAD>`/`<contract-HEAD>`/指纹）→ 总体结论（含「前端 v3-clean 宣言」判定、契约符合率、P0/P1/P2/P3 计数表）→ Top10 发现（按严重度×影响面排序，每条一段：现象/证据/建议）→ 各阶段报告索引 → 无法验证清单（含原因）→ 建议的后续工作排序（只列不做）。
2. `90-findings-register.md` 终稿：按严重度→类别排序，编号 F-001…，含全部字段。
3. **机械化验收清单（逐项执行并留痕）**：① §14.1 全部产出文件按「产出文件映射表」逐项存在；② 全量 ID 对账（R2 第 1 条重跑确认）；③ 严重度计数三方一致（台账/REPORT/各报告索引）；④ 全部 P0/P1 的「复核」字段非 N/A；⑤ 全部结论=无法验证的条目「无法验证原因」非空；⑥ 全部证据引用的 `evidence/` 文件存在（按映射表解析实际文件名）；⑦ command-log.md 中每条命令有退出码记录。

---

## 13. 无法验证规程（消除一切「需要提问」的场景）

遇到以下情况，一律按此规程处理，**不得中止、不得提问、不得猜测**：

1. **行号漂移**：方案线索行号对不上 → 按符号名/内容 grep 在冻结快照重新定位；仍找不到 → 该线索标记「已失效」，原疑点改按关键词全域搜索重查。
2. **文件不存在**（如 useSessionList 行数两说）→ 以冻结快照实测为准记录差异，不纠结基线。
3. **线上探测不可达** → 按 §2.3 确定性规则记「环境不可达」，相应结论降为静态代码判定。
4. **契约与代码不一致**：v4-contract 冻结副本是**规范性权威**——只要冻结副本可读，实现与契约不符即判【偏差】（按协议影响定级），**不因「可能实现更新/更旧」降级为无法验证**；发现中可附双方 git 时间戳证据供整改方参考（修复可能需 sidecar owner 协同，但判定本身不变）。【无法验证】仅限：权威文本不可获取 / 契约文本自相矛盾 / 适用版本无法确定三种情形，且必须填写具体原因。
5. **工具不可用**（二进制缺失/超时/磁盘不足）→ 按 §0.1/A1/A3 的确定性降级路径记【无法验证】并换手工方法（grep/通读）尽量覆盖静态部分，记录方法替换。
6. **意外写入事故**（阶段边界快检或 R4 发现真实仓库出现产出文件映射表之外的任何写入——不论写入对象是源码、配置、既存文件还是缓存类文件）：**统一处置，无事后豁免**：① 该事件标记为「**审计只读性失败**」，立即停止向真实仓库写入一切内容（含报告）；② 将已完成产出与事故现场（差异清单、时间、suspected 命令）完整复制到 `<RUN_DIR>/incident/`（**RUN_DIR 不可用兜底**：先按 A1 原子规则重试建立一轮 RUN_DIR；仍不可用则将事故现场完整输出到会话 stdout 作为唯一留痕载体，不再尝试任何文件系统写入）；③ 此后审计的只读分析阶段可继续，但一切产出只写 `<RUN_DIR>/audit-deliverable/`（RUN_DIR 不可用时同样以 stdout 为载体），不再写真实仓库；④ 不得删除任何已产生的文件（只读红线），不得中断审计的其他只读阶段；⑤ 事故本身作为执行异常在最终产出中显著记录（含差异全清单），供人工判定影响。
7. **发现本方案未覆盖的重要问题** → 自由探索 §11.9 兜底，按性质归入对应阶段报告或 80-free-exploration.md。

---

## 14. 产出物规范

### 14.1 产出文件清单（全部落 `docs/audit/`，create-only）

```
docs/audit/
  AUDIT-PLAN.md            # 本方案（已存在，禁止改动）
  10-inventory.md          # Phase A（含冻结快照块）
  20-v3-retirement.md      # B1
  21-legacy-passthrough.md # B2
  22-v4-completeness.md    # B3
  23-contract-conformance.md # B4
  24-errors-failclosed.md  # B5+B6
  30-code-quality-godfiles.md 31-state-machines.md 32-modularity.md
  33-redundancy.md 34-naming-comments.md   # C1-C5
  40-security.md           # D
  50-testing.md            # F
  60-docs-freshness.md     # G
  70-performance-traffic.md # E
  80-free-exploration.md   # H
  90-findings-register.md  # 全程累积的发现台账
  REPORT.md                # R5 执行摘要（最终交付）
  evidence/                # 原始证据：contract-notes.md（含契约冻结版本标识）、
                           # keyword-hits.md、command-log.md（每命令含退出码/耗时/超时位）、
                           # baseline-failures.md、live-probe.md（脱敏后）、其他命令输出摘录
```

注：线上探测原始响应只存 `<RUN_DIR>/probe/`；隔离副本、incident 与 audit-deliverable 目录均在 `<RUN_DIR>`（`/tmp/opencode/audit-<时间戳>/`）下，均不入仓库。

### 14.2 台账条目格式（90-findings-register.md）

文件头部必须有**冻结基线块**：`<webui-HEAD>`、内容指纹清单路径（`<RUN_DIR>/webui-baseline.sha256`）及其总指纹、`<contract-HEAD>`/契约内容指纹、冻结时间戳、`<RUN_DIR>` 与隔离副本路径、产出文件映射表引用。

```markdown
### F-NNN
- 标题：<一句话>
- 类别：协议v3残留|契约符合|代码质量|安全|测试|文档|性能|观察
- 严重度：P0|P1|P2|P3
- 结论：符合|偏差|有意决策|不适用|无法验证
- 证据状态：已确认|待复核
- 发现阶段：A|B1..B6|C1..C5|D|E|F|G|H|R
- 位置：`相对路径:行号`（基于冻结快照 <webui-HEAD>；可多处）
- 期望 expected：<依据权威应为何；含权威出处：文档名+节号+冻结版本标识>
- 实际 actual：<实现现状（引文 ≤5 行）>
- 证据：<复现命令 + 退出码 + 关键输出（≤10 行）；完整证据链链接 evidence/ 文件>
- 影响范围：<受影响的功能面/维护场景>
- 建议：<处置建议，不改代码>
- 复核：<第二条独立证据链/推导路径（P0/P1 必填；P2 抽中者填；其余 N/A）>
- 关联：<重复/相关 F 编号，无则 N/A>
- 无法验证原因：<结论=无法验证时必填；否则 N/A>
```

### 14.3 写作规范

- 一切位置引用必须 `路径:行号`（相对仓库根，基于冻结快照）。
- 每份阶段报告末尾附「本阶段发现索引」（F 编号列表）。
- 引文用代码块保留原文，禁止转述替代引文；证据摘要超限时应链接 evidence/ 完整文件（命令+退出码+环境+脱敏输出），不得截断丢失证据链。
- 表格优先；叙述只用于结论与推理链。
- 全程中文，专有名词/错误码/类型名保留英文原文。

---

## 15. 执行顺序与检查点

| 步骤 | 内容 | 完成判据 |
|---|---|---|
| 1 | Phase A 盘点校准与冻结 | 10-inventory.md 齐全（含冻结块：HEAD/内容指纹清单/RUN_DIR/副本四项验证/产出文件映射表），test/build/audit 基线已记录（含退出码） |
| 2 | 契约精读（§2.2） | evidence/contract-notes.md 含 v4 全节笔记+v3 能力清单+契约版本标识 |
| 3 | Phase B1-B6 | 五份报告+台账更新 |
| 4 | Phase C1-C5 | 五份报告+台账更新 |
| 5 | Phase D → E → F → G（严格串行） | 四份报告+台账更新 |
| 6 | Phase H 自由探索 | 80-free-exploration.md |
| 7 | Phase R 复核 | R1-R4 全部完成并留痕 |
| 8 | REPORT.md 终稿 | R5 机械化验收清单 ①-⑦ 全过 |

执行原则：**证据优先、先全后深、随时落档、严格串行**。任何阶段发现新线索影响前序结论时，回写前序报告并在 R2 交叉复核中统一，不推翻重来。

（方案完）
