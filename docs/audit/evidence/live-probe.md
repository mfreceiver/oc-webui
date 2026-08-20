# 线上探测记录（evidence/live-probe.md，脱敏后）

- 探测时间：2026-08-20 22:0x（Asia/Shanghai）；累计请求 7 次（≤10 上限）。
- 基址规则执行：首选 `http://192.168.3.197:14095` 各探测 2 次均返回「Client sent an HTTP request to an HTTPS server」（HTTP 400，文本体）——该端口现为 **HTTPS** 服务，对方案规定的 http:// 探测不可用 → 判定基址1失败，按规则回退 `http://127.0.0.1:4097` 各 1 次，全部成功。
- 原始响应只存 `<RUN_DIR>/probe/`；本文件只记录状态码、白名单头（content-type）、字段名清单与类型断言、结构示例（值脱敏）。
- 保守跳过：health 与 SSE 首帧探测（预算保留；契约 §3.2/§7.5 形状已有静态依据，不影响判定——如需可在后续工作补测）。

## 1. GET /slimapi/versions（回退基址，200，content-type: application/json）

| 断言 | 实测 |
|---|---|
| current | 4（number） |
| available | [3,4]（number 数组，升序） |
| sidecarVersion | "4.4.0" |
| capabilities 键集 | ["3","4"] |
| capabilities["4"] 键集 | globalSessions, auxiliaryFilters, sseReplay, qpImmediateFull, **readiness, expand**（六键=静态四+修订两键） |
| readiness 形状 | ready=true（boolean）；required=**10** 个 string；satisfied=**10** 个 string；satisfied ≡ required（逐元素相等） |
| required/satisfied ID 全集 | events.global.replay.v4 / events.token.replay.v4 / messages.expand.v4 / method.boundary.v4 / providers.redacted.v4 / representation.vary.v4 / selector.v4 / session.list.global.v4 / session.post-actions.v4 / session.single.projection.v4（UTF-8 字节序） |
| capabilities["4"].expand | 存在：categories=12 项、fragmentMaxBytes=8388608（与 capabilities["3"].expand 同形） |
| 判读 | 服务端按修订二/三全量实施；§3.3 十项全集已上线；expand 双键不变量（C-036）满足；session.post-actions.v4 ⇒ method.boundary.v4 蕴含（C-035）满足 |

## 2. GET /slimapi/sessions?v=4&limit=1（回退基址，200，content-type: application/json）

envelope 字段名与类型：`items`(array) / `nextCursor`(string) / `complete`(boolean) / **`degraded`(boolean=false，显式存在)**。

item[0] 字段名与类型（值全部脱敏/不记录）：

```
id: string; directory: string; parentID: null; projectID: string|null;
project: {id: string, worktree: string} | null（本样本无 name 键——name optional 符契约）;
title: string; agent: string|null; model: {id, providerID, variant} | null;
time: {created: NUMBER, updated: NUMBER, archived: NUMBER|null};
summary: {additions: number, deletions: number, files: number} | null;
tokens_input/tokens_output/tokens_reasoning/tokens_cache_read/tokens_cache_write: number|null;
revert: null; partial: boolean; degraded: boolean
```

**决定性判读**：
1. `time.created`/`time.updated` 为 **epoch-ms number**（非 ISO string）——与 v4 契约 §13.1 类型标注一致、与上游 schema `DateTimeUtcFromMillis` encode 方向一致、与 sidecar 测试 fixture 一致。
2. envelope `degraded` 为**必现 boolean**（修订 §13.4 生效中，非发布态 `degraded?: true` 可选形态）。
3. item 携带 `partial`/`degraded` 标记 + tokens 五平铺列 + project 对象——§13.1 canonical 形状实测成立（单查路由是否同形未测）。

## 3. GET /slimapi/health?v=4（基址1两次均为 HTTPS 端口错误文本 → 未获有效载荷；回退未执行——预算保守，静态判定为准）

## 4. SSE 首帧探测（跳过——预算保守；§7.5 meta 首帧字段序以冻结契约为静态依据）

---

## 补测附录（2026-08-20 深夜，审计完成后由编排会话补做；预算 3 次，全部成功）

背景：原探测因基址 1 已 HTTPS 化而保守跳过 health/SSE（见 §3/§4）。经用户决策补做。

### 补-1. GET /slimapi/health?v=4（https://192.168.3.197:14095，200，application/json）

http://127.0.0.1:4097 与 https 基址返回逐字节一致。字段名与类型断言（值脱敏/非敏感保留）：

```
slimapi_contract: 4(number)
sidecar: {ok: true(boolean), version: "4.4.0"(string)}
server: {api_version: 4(number), accepted_client_versions: [3,4](number[])}
schema: {degraded: false, version: 4, clientMin: 3, clientMax: 4}
features: {tokenCoalesce/permissionEvents/serverMerge/transformAbsorb/tokenStream/thresholdedSkeleton: true,
           skeletonInlineOutputMaxBytes: 4096, allowlist:{enabled:false, droppedEvents:0}}
auxiliary: {available: true, mode: "db"}
```

判读：v4 单视图（api_version=4 / accepted=[3,4]）——F-004 所指「v2/v3 双视图并行期」注释确已过时；sidecar 4.4.0 与 versions 探测一致。

### 补-2. SSE 首帧（GET /slimapi/events?v=4，https 基址，-k，6s 窗口）

断言（契约 §7 逐条，值脱敏）：

| 断言 | 实测 |
|---|---|
| 首帧 `event: slimapi.meta` 无 `id:` 行 | ✓ |
| meta data 字段序 | subscriberId, tokens(false), capabilities, epoch, seqBase —— 与契约字段序一致 ✓ |
| meta.capabilities 形状 | `{"sseReplay":true}`（能力子集对象）✓ |
| epoch | 16hex 随机 boot nonce ✓ |
| 后续帧 id 语法 | `g:<epoch>:<seq>`（全局帧）✓ |
| digest 帧 | status:"busy"(字符串)；updatedAt: **epoch-ms number**（第三次独立佐证 F-001/F-018）；turnIncarnation/turn 存在；**changed:["<本帧sid>"] 显式存在**（F-032「changed 已消费」再证） |
| 心跳 | `event: server.heartbeat` / `data: {}` ✓ |

### 补-3. pnpm audit --prod（用户决策补做，非 HTTP）

结果：**No known vulnerabilities found**（exit 0）。原「npm audit ENOLOCK 无法验证」项销账：仓库使用 pnpm-lock，pnpm 通道审计通过。

### 仍未补验

- 行级测试覆盖率：需新增 @vitest/coverage-v8 dev 依赖，违反零新依赖约束，经用户决策跳过。
