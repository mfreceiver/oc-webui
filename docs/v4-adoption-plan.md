# V4 协议适配与新能力消费 实施方案 v2

> 触发：oc-slimapi 4.2.0 上线通告（ses_fe74695...，2026-08-19）；用户 m00463 约定届时完成适配。流程：rev-cgpt 审阅（rid=rv_20260819-181903）→ v2 吸收 4 BLOCKER+3 RISK+2 NIT → 立即实施（m00377 模式）。
> live 探测基线（2026-08-20 @https://192.168.3.197:14095 ——该探测基址现为 HTTPS（caddy tls internal），F-036 同步）：sidecar 4.2.0，readiness 9/9 satisfied ready:true；v4 sessions ETag 实测 304 往返；v4 providers 投影零敏感字段；v4 global item = directory/project/projectID/tokens_{input,output,reasoning,cache_read,cache_write} 五平铺列+partial/degraded，**无 tokens_total**；SSE `?v=4` 首帧 meta 带 epoch/seqBase/sseReplay:true。

## 全局约束

- 零新依赖；`?v=3` 逐字节冻结；回退=代码改动+重部署（**非运行时降级能力**，有意 fail-closed，不自动降回 v3）。
- 定位用函数/符号名（行号已漂移——events URL 构造在 connect.ts `eventsUrl` 附近、expand 构造在 endpoints.ts expandMessageCategory 路径附近）。
- 每任务 TDD；build 零错+全量绿+NUL 干净。

## 能力消费矩阵（R4：触发点→API→状态所有者→UI→降级→测试）

| 能力 | 触发点 | API | 状态所有者 | UI 消费 | 降级 | 测试 |
|---|---|---|---|---|---|---|
| session.list.global | 协商选 4 | getSessions（global 分支既有） | useRecentSessions/useSessionList | 左栏列表 | 协商门闩不满足→不选 4 | 协商矩阵+global digest 合并 |
| representation.vary/ETag | 自动 | modeGet etag 接缝（既有） | etagCache | —（304≈0 body） | epoch 失效 | epoch 竞态三例 |
| session.single.projection | ContextTab 选中会话字段不完整时 | getSession(sid)（既有，经 modeGet 自动 ?v=4） | ContextTab 本地 | 上下文长度权威值 | 查询失败→已知值求和+「数据不完整」 | T3 测试矩阵 |
| providers.redacted | getProviders（既有闭合投影） | — | useModelCatalog | 模型选择器 | v3 仍透传（投影防御不变） | v4 fixture 回归 |
| events.global.replay/epoch | SSE meta 帧 | — | replay 层（唯一解析所有者）→SseState.epoch | 同 epoch 重连免全量刷 | meta 缺失→现状行为 | epoch 五例 |
| method.boundary | **错误可读化**（防御性 UX，非主动消费——客户端无调用不适用方法的路径，明确降级定位） | — | — | errorCopy 文案 | — | 405 文案例 |

## Task 1（fixer-A）：协商门闩 + global 模式激活 + onDigest global-first

**写域**：src/api/protocol.ts、src/api/endpoints.ts、src/composables/useRecentSessions.ts(+test)、src/composables/useSessionList.ts(+test 如需)。

1. **协商**：`CLIENT_SUPPORTED_WIRE = [3,4]`；选 4 的**启动门闩**=available 含 4 **且** `capabilities["4"].globalSessions === true`（readiness 门闩在协商层一次性校验；不满足→仍选 3，杜绝 UI 半激活）。**协商测试矩阵**（改写既有 [3,4]→3 预期）：404→v2、400 version_required、available `[3]`→3、`[3,4]`+cap→4、`[3,4]` 无 cap→3、`[4]`+cap→4、`[4]` 无 cap→fail-closed 错误、无交集→错误、畸形→错误。
2. **isGlobalSessionsMode()**：`cachedMode?.selectedWireVersion === 4 && capabilities["4"].globalSessions === true`（双保险）。
3. **onDigest global-first 分支**（B1 核心，新增代码非「激活」）：wire=4 下 `recent.onDigest(payload)` **不进** directionalRefreshLegacy——连续 digest 合并/防抖为一次 global refresh（5s trailing，复用既有 global refresh 路径+ETag）；deleted 帧→global 列表内定点移除。测试：wire=4 已知收藏目录 digest→**零逐目录请求**（断言无 directory 参数请求）；连续 digest 合并 1 次；刷新中收到 digest 不重入。
4. **tokens 列运行时解析**（B3 前置）：SessionSkeleton 增可选 `tokenColumns`（五列显式 nullable number）+`partial`/`degraded` + 列表层 `pageDegraded` 传播（global 加载器解析 envelope degraded 并透出）；非法值（undefined/非有限/负数）→ 解析为缺失并标记不完整，**null 显式归零**（协议语义写注释）。MainShell 把 `recent.pageDegraded` 传 ContextTab 新 prop `sessionPageDegraded?: boolean`。

## Task 2（fixer-A）：ETag epoch 代次 + SSE epoch 恢复策略

**写域**：src/api/etagCache.ts(+test)、src/sse/（replay/connect+test）、src/views/MainShell.vue(+test)。

1. **etagCache 生产级 epoch 维度**（B2 核心）：模块级 `globalGeneration`；`epochBump()`=代次递增+清空 entries；lookup 捕获 {keyGeneration, globalGeneration} 快照；store **双 CAS**（key 代次+全局代次都匹配才写入）→ epoch 前在途 miss/命中请求均不能回填。测试三例（R-B2）：旧 epoch miss 请求在 epochBump 后 200 返回不回填；旧 epoch 命中请求迟到不覆盖；v3/v4 同 path（?v= 不同）不互命中。
2. **SSE epoch 单一所有权**（R1 核心）：meta 帧解析**只在 replay 层**（已解析 epoch）→ 经 SseState.epoch 暴露，MainShell 只消费不重复解析。恢复策略：首个 meta=建基线（不 resync）；**同 epoch 重连（wire=4 且 replay 成功）→ 不触发 full resync**（v4 新行为，兑现「服务端真重放生效」）；epoch 变化→恰一次 full resync+`epochBump()`+既有 resetTurnEdges 链；**v3 维持现状**（server.connected→full resync，两代策略显式分开）。测试五例：initial meta 基线/same-epoch 重连零全量/changed epoch 恰一次/meta 缺失畸形→现状/connected+meta 同批不双恢复。

## Task 3（fixer-B，A 完成后串行）：tokens 权威化 + 错误可读化

**写域**：src/components/panes/ContextTab.vue(+test)、src/composables/useModelCatalog.ts(+test)、src/api/errorCopy.ts(+test)、src/api/endpoints.test.ts（v4 provider fixture 例）。

1. **ContextTab 上下文长度权威化**（B3 核心，数据链显式）：选中会话 skeleton 五列完整（全 present 且有限≥0）且 !partial && !sessionPageDegraded → 五列和=权威总量；字段不完整/partial/page degraded → **调 getSession(sid) 单查**（v4 single projection，真实消费点）拿 canonical 五列；单查也失败或不完整 → 已知值求和+显示「数据不完整」标记。null=0（显式）；模型 limit 仍走 useModelCatalog 算百分比（无 limit→只显 token 数）。测试矩阵：全零/含 null/字段缺失/非有限值/partial/page degraded/单查失败。
2. **useModelCatalog 错误链**（R3 核心）：catch 后经 `errorCopy()` 转文案（现在直存 err.message）；errorCopy.ts 加三码文案：405 `method_not_applicable`（该方法在 v4 视图不适用）、502 `provider_upstream_malformed`（上游服务返回数据异常）、413 `provider_projection_limit`（响应超出安全投影上限）。端到端测试 405/502/413 各 1 例（mock ApiError→UI 文案）。
3. **providers v4 fixture 回归**（N1：生产代码原则上不改）：fixture=无 env/key/options/apiKey 的 v4 投影形状 → projectProviders 正常通过且输出闭合投影；仅测试失败才允许改实现。

## Task 4（编排者）：版本线+终验+部署

- 提交代码后 `pnpm version 4.1.0`（**显式版本号**——`minor` 会得 3.2.0；该命令自动建 commit+tag，**不重复手工 tag**）；核对 package.json+tag v4.1.0 指向+UI 标题展示。
- 终验：build 零错+全量绿+NUL+dev 冒烟+rsync+双入口 200。流量复测：v4 sessions 304 占比不劣于 v3 基线；global 模式 sessions 总请求数显著低于 legacy 扇出。

## 执行切分（修订：B 串行在 A 后）

- **fixer-A**：T1→T2（背景任务）。
- **fixer-B**：T3，**A 完成后派发**（依赖 A 的 tokenColumns 解析接口+MainShell prop；且 ContextTab 单查需 wire=4 已激活才有意义）。
- T4 编排者收口。「缺陷超 2 处停下」模糊阈值废除（B1）：onDigest global-first 是切换**前置条件**，A 必须自身验收通过。
