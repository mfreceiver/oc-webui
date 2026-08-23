# 20-v3-retirement.md — B1 v3 协议可淘汰性审计

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/20-v3-retirement.md。
> 基准：冻结快照 <webui-HEAD>=3089980；契约冻结副本 v4-contract@v4.4.0。全部行号基于 `<RUN_DIR>/webui-run`（=冻结指纹）。

## 1. 运行时路径核验（命题：不存在能发出非 v4 请求的运行时代码路径）

逐点证据（全部「通读 + grep」双链，退出码 0）：

| 检查点 | 位置 | 结论 | 证据 |
|---|---|---|---|
| `wireVersionParam()` | protocol.ts:239-241 | 恒 `[v, String(wireVersion)]`；唯一调用形态 `wireVersionParam(WIRE_VERSION)`，WIRE_VERSION=4（protocol.ts:198） | 全部 7 个调用点（endpoints.ts:254/319/491（间接 via withWireParam）/1071/1312、health.ts:86/318、connect.ts:101、useTokenStream.ts:83）均传 WIRE_VERSION |
| `withWireParam()` | endpoints.ts:319-321 | 恒追加 `wireVersionParam(WIRE_VERSION)` | 唯一常量来源 |
| `modeGet/issueModeGet` | endpoints.ts:253-266 | `params = [...query, wireVersionParam(WIRE_VERSION)]`——所有读端点 GET 恒 ?v=4 | 通读 |
| `modeWrite/modePost` | endpoints.ts:1063-1094 | `params.set(...wireVersionParam(WIRE_VERSION))`——写端点恒 ?v=4 | 通读 |
| `qpGet` | endpoints.ts:1310-1321 | 恒 ?v=4 | 通读 |
| 控制流 SSE | connect.ts:99-101 | `url = '/slimapi/events' + ?v=4`；重连同 URL | 通读 |
| token 流 SSE | useTokenStream.ts:80-84 | `streamUrl` 恒 ?v=4 | 通读 |
| health/probe | health.ts:84-88/315-322 | 恒 ?v=4 | 通读 |
| `fileUrl()` | endpoints.ts:1482-1484 | `/slimapi/file/content?directory=&path=`——**无 ?v=4**（见下判定） | 通读 |
| versions 协商 | endpoints.ts:177-228 | 裸 GET 无 query（契约豁免端点）✓ | 通读 |
| URL 硬编码 `v=3`/`v=2` | 全仓 grep | **零命中**（`grep -rn "v=3" src/api src/sse` 无输出） | 命令留痕于本表 |
| `tokens=1` 参数 | 全仓 grep | **零命中**（C-063 符合：v4 禁止复用统一流） | 同上 |

**fileUrl 无 ?v=4 判定**：`fileUrl` 产出的是 **markdown 链接 href**（`/slimapi/file/content?directory=…&path=…`），其消费方式有二：① `getFileContent`（endpoints.ts:1515-1544）经 `modeGet` 发起实际请求——**请求侧恒补 ?v=4**（modeGet 统一注入）；② `parseFileContentHref`（endpoints.ts:1553-1589）只做同源路径归一反解，不发请求。href 本身不带 v 不构成请求路径。**结论：运行时不存在非 v4 请求路径。符合。**

### S5 定性（apiRequest/apiGet 废弃通道疑点）

- 证据：`grep -rn 'apiRequest\|apiGet' src`（排除 client.ts 自身与测试）→ **零生产调用方**；唯一非测试命中是 endpoints.ts:15 的注释（说明其已不被端点层使用）。client.test.ts 全量覆盖二者行为。
- 判定：**死导出通道**（F-017，P3/代码质量）。风险：二者不自动加 `?v=4`，未来若被误用会发出版本缺失请求（sidecar 按 §2 状态表对无 `v` 的 v3-only 终态回 400 `unsupported_version` supported:[3]——fail-closed 可见，非静默）。处置建议：删除或改为模块私有；不建议保留导出。

## 2. 常量与命名残留定性

| 残留 | 位置 | 现状 | 结论（两轴） | 处置建议 |
|---|---|---|---|---|
| `V3_QUERY` | protocol.ts:169-172 | 值=`{version:'v', directory:'directory'}`，注释已按 v4 契约 §1/§5 描述；全仓 12 处消费（endpoints.ts:63/256/1072 等），语义=「通用 query 键名」 | 偏差（命名）·P2·已确认（F-002） | 改名 `WIRE_QUERY` 或 `COMMON_QUERY_KEYS`；纯机械替换 |
| `V3_ENVELOPE` | protocol.ts:244-248 | 值=`{items,nextCursor,complete}`；**注释错误有二**：① 称「适用 messages/sessions/sessions/status 三端点」——契约 §4.3 status **不 envelope 化**（endpoints.ts:25 注释自己也说 status 不 envelope 化，自相矛盾）；② 引用「契约 §3 [草案]」字样过时 | 偏差（注释+命名）·P2·已确认（F-002） | 改名 `PAGE_ENVELOPE` 并修正注释（删 status 字样） |
| `VERSIONS_FIELDS` | protocol.ts:251-256 | 值=current/available/capabilities/sidecarVersion；注释「/slimapi/versions 响应字段（契约 §2 [草案]）」——§2 是 selector 状态表，versions 在 §3.1；「[草案]」过时 | 偏差（注释）·P3·已确认 | 注释改为「v4-contract §3.1」 |
| `WIRE_VERSION`/`CLIENT_SUPPORTED_WIRE` | protocol.ts:198/208 | 恒 4 / [4] | 符合 | 保留 |
| `V4_CAPABILITY_KEYS` 注释 | protocol.ts:210-212 | 「B5a 阶段仅探测（**selectedWireVersion 恒 3**，不触发 V4 行为）」——v4-only 下 selectedWireVersion 恒 4，注释描述已废弃的过渡阶段 | 偏差（过时注释）·P2·已确认（F-003，方案 S3 定位准确） | 删该句或改为「协商成功即恒 4」 |
| `V4_RESYNC_REASONS` 注释 | protocol.ts:224-227 | 「消费端（**HomeView**/useTokenStream）」——HomeView 已更名 MainShell（迁移注释 MainShell.vue:4 自证） | 偏差（过时注释）·P3·已确认 | 改 MainShell |

## 3. 类型残留定性

| 类型 | 位置 | 定性 | 结论 | 建议 |
|---|---|---|---|---|
| `LegacyContent` | protocol.ts:46-52 | `/file/content` 响应体（上游 legacy 命名 FileContent 的如实镜像；注释引用 v3-contract §10.a file 组——**仍是现行契约事实**，该路由 v4 零分叉） | 符合（保留）——「Legacy」是上游端点名，非 v3 残留 | 保留（可加注释说明命名来源） |
| `LegacyEntry` | protocol.ts:380-386 | 同上（/file 列表项） | 符合（保留） | 同上 |
| `PromptInput` 别名 | protocol.ts:489-490 | `@deprecated` 别名，注释明示让位 TextPromptInput | 偏差（死导出）·P3·已确认（F-013，S9 属实） | 反查全仓引用：仅 protocol.ts 自身与测试——可删 |
| `DigestPayload` | protocol.ts:443-463 | 注释「（v2 契约 §3；v3 帧形不变）」——出处链过时（现行为 v3-contract §7 冻结）；**类型错误**：`archived?: boolean` 而契约 digest `archived` 为 epoch-ms 数字（INTERFACE_MAP §3 行：`"archived"?(epoch_ms)`）；`SessionSkeleton.time` 整体声明为 `{created?: string; updated?: string; archived?: string}` 而 wire 实测为 number（live-probe.md 决定性判读）| 偏差（类型+注释）·P2·已确认（F-018，与 F-001 同根） | 类型改为 number 并归一解析（外部并发修复采用 toTs 双形容忍，可参考） |
| `SessionSkeleton.time` / `DirectoryEntry.lastUpdated` | protocol.ts:331/372 | 声明 string，wire number（详见 F-001/F-018） | 偏差·P2·已确认 | 同上 |

## 4. 防御代码定性

| 防御 | 位置 | 定性 | 结论 |
|---|---|---|---|
| `normalizeStatusMap()` envelope/items 歧义折叠 | endpoints.ts:863-884（方案线索 863-884 精确命中） | 兼容「旧草案 envelope」——v4 wire 上 sessions/status 恒裸 Record（契约 §4.3/发布态注载），该分支为**不可达防御**；注释自称防御（endpoints.ts:25-27/870） | 偏差（防御性死代码）·P3·已确认（F-011，S8 属实）。可删（连同 foldStatusEntries 900-922 与顶层数组分支 865-866）；删除收益：-60 行 + 消除「status 会不会 envelope」的错误暗示 |
| `foldStatusEntries()` 双形态折叠 | endpoints.ts:899-922 | 同上（[{sid,…}]/[{sessionID,…}] 形态 v2/v3 wire 均无） | 同上 F-011 |
| `pickErrorPayload()` 嵌套 `{error:{code}}` 防御 | client.ts:228-236（方案线索 232-236 命中） | 注释自认「Defensive only」；sidecar 错误体恒平坦（契约/INTERFACE_MAP 佐证） | 偏差（防御性死代码）·P3·已确认（F-012，S18 属实）。风险极低；可删可留，倾向删（-4 行） |
| `RESERVED_HEADER_NAMES` | client.ts:42-45 | **方案线索失准修正**：实际只含 x-client-name/x-client-version，**不含** x-opencode-directory。客户端从不发送 directory 头（client.test.ts:71-93 断言 + endpoints 全走 query）——契约 §5.2「前端不得再发 directory header」经**行为**满足而非**保留名单**满足 | 符合（行为层）·已确认。P3 观察：若未来有调用方经 opts.headers 传入 x-opencode-directory，client.test.ts:149 表明其会被透传（消费集路由将 400）——可考虑把该头加入 RESERVED 名单作纵深防御 |

## 5. 测试残留

- **S1**：`ChatMessageList.test.ts:83` `selectedWireVersion: 2` mock——冻结快照实测仍在（A4 台账「selectedWireVersion」44 命中之一）。定性：误导性 fixture（wire=2 在生产恒不可能出现；mock 值只为穿透某判定，但在 v4-only 语境制造「wire 可为 2」的错觉）。F-010，P3。处置：mock 改 4。
- A4 台账中其余测试类 v3 命中（endpoints.test.ts 等的 v3 envelope/草案形态用例）：多数是**有意的负向/防御用例**（校验 fail-closed 行为），保留合理；仅上条属误导性命名。逐条清单见 evidence/keyword-hits.md「selectedWireVersion/v3」节。

## 6. 文档残留（协议相关；深挖归 Phase G）

- README「双模协议（v3 优先）」等——登记 F-031（Phase G 主位置）。
- docs/*.md 内 sidecar 4.2.0/readiness 9 项引述——登记 F-032（Phase G）。

## 7. 「前端 v3-clean 宣言」结论

**运行时层面可以宣称 v3-clean**：全部 HTTP/SSE 请求路径恒 `?v=4`（或契约豁免的裸 versions），无 v3 请求能力、无回退分支、无 tokens=1、无 directory 头、无 v3 URL 构造。

**但要达到「无误导维护者」的完全 clean，需以下最小变更集**（只建议不实施）：

| # | 变更 | 文件:行 | 类型 |
|---|---|---|---|
| 1 | `V3_QUERY`→`WIRE_QUERY`、`V3_ENVELOPE`→`PAGE_ENVELOPE`（并修注释） | protocol.ts:169/244 | 改名 |
| 2 | 删除 V4_CAPABILITY_KEYS 注释中「selectedWireVersion 恒 3」句 | protocol.ts:211 | 注释 |
| 3 | 修正 health.ts 双视图注释为 v4 单视图 | health.ts:59-64 | 注释 |
| 4 | 删除 normalizeStatusMap 旧草案分支 + foldStatusEntries | endpoints.ts:863-922 | 死代码 |
| 5 | 删除 PromptInput 别名 / apiRequest+apiGet 死导出 | protocol.ts:489 / client.ts:117-147 | 死导出 |
| 6 | 修正 SessionSkeleton.time/DigestPayload.archived 类型为 number | protocol.ts:331/460 | 类型 |
| 7 | connect.ts/useTokenStream 的「sidecar 现网零实现 meta / never emits id:」注释更新 | connect.ts:121-124、useTokenStream.ts:23/306 | 注释 |
| 8 | ChatMessageList.test.ts wire=2 mock 改 4 | ChatMessageList.test.ts:83 | 测试 |

## 本阶段发现索引

F-001*、F-002、F-003、F-005、F-006、F-010、F-011、F-012、F-013、F-017、F-018（*F-001 主体在 B4/B3 联判，见台账）
