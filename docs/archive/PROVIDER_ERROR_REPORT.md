# Provider/Model 错误链路调研报告

> **[ARCHIVED @ 2026-08-23]** errorCopy 8 码与 ProviderErrorCard/Shape 已实现；遗留 2 未竟项（ChatView.vue:908 类型保留、DigestPayload.lastError 展示）已转记 docs/HANDOFF.md。原路径 PROVIDER_ERROR_REPORT.md。
> 只读调研，2026-08-21

---

## 结论

**slimapi 可以传递 provider 错误**，但当前应用无法展示。具体：

- **能**：slimapi 的扁平 `{code, ...fields}` 错误体（`src/api/client.ts:7-10`）支持任意 error code；后端可按需新增 `provider_rate_limited`、`provider_quota_exceeded`、`provider_context_length_exceeded`、`provider_unauthorized` 等 code。
- **不能**：当前协议层/前端缺少以下环节——① 无对应 error code 定义；② `sendError` 仅存 `errorCopy()` 后的 zh-CN 字符串（类型信息丢失）；③ `DigestPayload.lastError` 存了但不展示；④ SSE 与 token stream 错误均以通用字符串吞入。
- **条件**：需 slimapi 写路径（`/session/{sid}/prompt_async`）在 provider 返回限额/超限/鉴权错误时，将 upstream 错误转换为结构化 `{code, message, ...fields}` 响应；前端补充解析与展示层。

---

## 1. 错误链路总览

```
slimapi HTTP 响应 → apiErrorFromResponse() → ApiError {code, message, httpStatus, fields}
                                                      ↓
sendPrompt()/executeCommand() catch → errorCopy(err) → zh-CN string → sendError → StatusSlot
                                                      ↓
                                            (类型信息丢失)
```

另有三条并行链路：

```
① SSE 控制面 (digest 帧) → DigestPayload.lastError → useRecentSessions → statuses map
   → 无组件读取（完全丢失）

② token stream (SSE) → useTokenStream.lastError → ChatView streamReconnecting 判定
   → 仅显示"重连中"横幅（具体错误丢失）

③ SSE 连接层 → SseState.lastError → MainShell
   → 仅用于诊断面板，不面向用户
```

---

## 2. 证据：文件/行号对照

### 2.1 slimapi 错误接收入口

| 入口 | 文件 | 行 | 行为 |
|---|---|---|---|
| HTTP 非 2xx | `src/api/client.ts:103-143` | `apiErrorFromResponse()` | 解析扁平 `{code, ...fields}`，构造 `ApiError` |
| HTTP fetch 拒绝 | `src/api/client.ts:372-387` | `bareFetch()` catch | 映射为 `network_error` ApiError |
| SSE 连接失败 | `src/sse/connect.ts:225-231` | `run()` catch | `throw new Error(\`HTTP ${status}\`)` — 通用字符串 |
| SSE 连接重试 | `src/sse/connect.ts:269` | `state.lastError` | 仅存 `err.message` 字符串 |
| token stream 503 | `src/composables/useTokenStream.ts:366-376` | 503 分支 | 硬编码 `"token stream 503（订阅已满）"` |
| token stream 其它 | `src/composables/useTokenStream.ts:377,405` | `!res.ok` + catch | `err instanceof Error ? err.message : String(err)` |

### 2.2 当前存在的 provider 相关 error code

| code | 文件 | 行 | zh-CN |
|---|---|---|---|
| `provider_upstream_malformed` | `src/api/errorCopy.ts:11` | | 上游服务返回数据异常 |
| `provider_projection_limit` | `src/api/errorCopy.ts:12` | | 响应超出安全投影上限 |
| `upstream_http_<N>` 模板 | `src/api/errorCopy.ts:43-44,105-109` | | 上游服务返回错误（HTTP {N}） |
| `upstream_unavailable` | `src/api/errorCopy.ts:126-128` | | 上游服务暂不可用 |
| `method_not_applicable` | `src/api/errorCopy.ts:10` | | 该方法在 v4 视图不适用 |

### 2.3 不存在的 error code（缺失）

以下常见 provider 错误码在 `src/api/errorCopy.ts`、`src/api/protocol.ts`、`src/api/client.ts` 中均 **不存在**：

- `rate_limit` / `rate_limited` / `provider_rate_limited`
- `quota_exceeded` / `insufficient_quota`
- `model_overloaded`
- `context_length_exceeded`
- `unauthorized` / `authentication_failed`
- `model_not_found`
- `provider_error`（该码仅出现在 `endpoints.test.ts:2431` 的 getProviders 安全测试中，且被 sanitize 清除）

Grep 确认结果（空）：
```
grep: rate_limit|quota_exceeded|insufficient_quota|model_not_found|model_overloaded|context_length|unauthorized
→ 零匹配
```

### 2.4 错误展示能力

| 组件 | 文件 | 行 | 展示内容 | 能否展示 provider 错误 |
|---|---|---|---|---|
| **StatusSlot** | `src/components/chat/StatusSlot.vue:159-164` | | `发送失败：{{ sendError }}` + 重发按钮 | 只能展示通用 zh-CN 字符串 |
| **ChatView 横幅** | `src/components/chat/ChatView.vue:1314-1319` | | `中止失败：{{ abortError.message }}` | 只能展示通用字符串 |
| **ChatView 横幅** | `src/components/chat/ChatView.vue:1326-1329` | | `模型目录加载失败：{{ modelsError }}` | 仅 catalog 加载 |
| **ChatView 横幅** | `src/components/chat/ChatView.vue:1322-1325` | | `目录清单加载失败：{{ catalogsError }}` | 仅 catalog 加载 |

### 2.5 DigestPayload.lastError — 存了但不展示

| 环节 | 文件 | 行 | 说明 |
|---|---|---|---|
| 协议定义 | `src/api/protocol.ts:482-483` | `lastError?: unknown` | `DigestPayload` 字段 |
| 协议定义 | `src/api/protocol.ts:502` | `lastError?: unknown` | digest 帧专用 |
| 存储 | `src/composables/useRecentSessions.ts:979-981` | `entry.lastError = payload.lastError` | 写入 `SessionStatusEntry` |
| SessionStatusEntry | `src/api/protocol.ts:483` | `lastError?: unknown` | 声明但无消费 |
| **展示** | — | — | **无组件读取** |

### 2.6 发送错误链路（类型丢失点）

`src/components/chat/ChatView.vue:819-821`:
```typescript
catch (err) {
  sendError.value = errorCopy(err)  // ← ApiError → zh-CN 字符串，类型丢失
}
```

`errorCopy()` 位于 `src/api/errorCopy.ts:87-138` — 仅返回 zh-CN 字符串，不保留原始 code。

### 2.7 getProviders sanitize

`src/api/endpoints.ts:449-458` — `getProviders()` 显式清除原始 ApiError 的 message/fields，防止敏感信息泄露：
```typescript
if (error instanceof ApiError && error.httpStatus > 0) {
  throw new ApiError({
    code: error.code,
    message: `${error.code} (HTTP ${error.httpStatus})`,
    httpStatus: error.httpStatus,
    retryAfterSeconds: error.retryAfterSeconds,
  })
}
```

---

## 3. 丢失点汇总

| # | 丢失点 | 影响 |
|---|---|---|
| 1 | `sendError` 仅存 `errorCopy()` 后的 zh-CN 字符串 | UI 无法区分「模型限额」vs「网络不可达」vs「上游超时」 |
| 2 | `DigestPayload.lastError` 存了但无组件渲染 | 后端下推的 busy 状态错误被完全浪费 |
| 3 | SSE 连接错误仅存通用 `err.message` | 连接级 provider 错误无法透传 |
| 4 | token stream 503 硬编码为通用文案 | 无法区分订阅已满 vs 其他限流 |
| 5 | `getProviders()` sanitize 清除 fields | 但这是安全设计，不应绕过 |
| 6 | 无对应 error code 在 `errorCopy.ts` | 即使 slimapi 返回 `rate_limit`，也走 `发生未知错误` 兜底 |

---

## 4. 最小可行方案

### 4.1 slimapi 侧（需后端配合）

在 `prompt_async` 写路径（`/slimapi/session/{sid}/prompt_async`）的 error response 中，将 upstream provider 错误转换为结构化 code：

| slimapi 应返回的 code | HTTP | 语义 |
|---|---|---|
| `provider_rate_limited` | 429 | 模型限流 |
| `provider_quota_exceeded` | 429 | 配额超限 |
| `provider_model_overloaded` | 503 | 模型负载高 |
| `provider_context_length_exceeded` | 413 | 上下文超长 |
| `provider_unauthorized` | 401 | API key 鉴权失败 |
| `provider_model_not_found` | 404 | 模型不存在/不可用 |

同时可携带 `fields` 中的额外信息（需安全审查）：
```json
{
  "code": "provider_rate_limited",
  "message": "模型 xxx 当前已到限额",
  "provider": "openai",
  "model": "gpt-4",
  "retry_after": 60,
  "quota_reset_at": 1724236800000
}
```

### 4.2 前端数据契约

**新增 error code 映射** — `src/api/errorCopy.ts` 补充：

```typescript
const PROVIDER_ERROR_COPY: Record<string, string> = {
  provider_rate_limited: '模型访问频率超限，请稍后重试',
  provider_quota_exceeded: '模型已到限额，请检查用量',
  provider_model_overloaded: '模型当前负载较高，请稍后重试',
  provider_context_length_exceeded: '上下文长度超出模型限制',
  provider_unauthorized: '模型 API 鉴权失败，请检查配置',
  provider_model_not_found: '模型不可用，请检查模型配置',
}
```

**保留原始 error code** — `src/components/chat/ChatView.vue` 修改：

```typescript
// 当前（类型丢失）:
// sendError.value = errorCopy(err)
// 改为:
const error = err instanceof ApiError ? err : null
sendError.value = errorCopy(err)  // 保留 zh-CN
sendErrorCode.value = error?.code ?? null  // 新增：保留原始 code
sendErrorFields.value = error?.fields ?? null  // 新增：保留 fields
```

**StatusSlot 增强** — `src/components/chat/StatusSlot.vue`：

```typescript
props: {
  sendError?: string | null
  sendErrorCode?: string | null      // 新增
  sendErrorFields?: Record<string, unknown> | null  // 新增
}
```

展示区分：
```html
<!-- 当前：通用错误横幅 -->
<!-- 改为：根据 code 显示不同 UI -->
<p v-else-if="showLastError" class="status-slot__error" data-testid="status-last-error" role="alert">
  <template v-if="sendErrorCode === 'provider_rate_limited' || sendErrorCode === 'provider_quota_exceeded'">
    <!-- 限额/限流：特殊 UI -->
    <span class="status-slot__error-icon">⚠️</span>
  </template>
  {{ sendError }}
  <button type="button" @click="emit('resend')">重发</button>
</p>
```

**DigestPayload.lastError 展示** — 新增 `src/components/chat/SessionStatusError.vue`：

从 `sessionStatus.lastError` 中提取并展示。由于 `lastError` 类型为 `unknown`，需要与 slimapi 约定其形状。建议：

```typescript
// 约定 lastError 形状（digest 帧）
interface SessionLastError {
  code: string
  message: string
  provider?: string
  model?: string
  retryAfter?: number
}
```

### 4.3 需要新增/更新的测试

| 测试文件 | 新增内容 |
|---|---|
| `src/api/errorCopy.test.ts` | 新增 provider 错误码文案测试（7 个新 code） |
| `src/components/chat/ChatView.test.ts` | 验证 catch 后保留 `sendErrorCode`/`sendErrorFields` |
| `src/components/chat/StatusSlot.test.ts` | 验证不同 error code 显示不同 UI |
| `src/api/endpoints.test.ts` | 可选：验证 slimapi 返回 provider error 时正确解析 |
| `src/composables/useRecentSessions.test.ts` | 验证 `DigestPayload.lastError` 正确存储 |
| 新增 | `SessionStatusError.vue` 单元测试 |

### 4.4 无需修改的环节

| 文件 | 原因 |
|---|---|
| `src/api/client.ts` | 扁平 `{code, ...fields}` 已支持任意 code，无需改 |
| `src/sse/parse.ts` | SSE 解析器纯帧层，不改 |
| `src/sse/connect.ts` | 控制面 SSE 不应感知 provider 语义 |
| `src/api/protocol.ts` | `DigestPayload.lastError: unknown` 已宽松，无需改 |

---

## 5. 建议 UI 方案

### 发送时 provider 错误

```
┌──────────────────────────────────────────────┐
│  ⚠️ 模型已到限额（gpt-4）                     │
│  请检查 API 用量或稍后重试                     │
│  ┌──────────┐   ┌──────────┐                 │
│  │  重发     │   │  查看详情 │                 │
│  └──────────┘   └──────────┘                 │
└──────────────────────────────────────────────┘
```

- 使用现有 `chat-view__banner` 样式（`error-container` 背景）
- 保留「重发」按钮
- 新增「查看详情」可展开显示 `fields` 中的额外信息
- 限额类错误显示 `retry_after` 倒计时

### DigestPayload.lastError 展示

- 在 StatusSlot 的 LastError 优先级位置展示（当前仅展示 `sendError`）
- 新增 `sessionLastError` prop，与 `sendError` 互斥（`sendError` 优先）
- 展示方式与发送错误横幅一致

---

## 6. 方案依赖关系

```
1. slimapi 后端新增 provider error code  ← 外部依赖，需协调
       ↓
2. errorCopy.ts 新增文案映射            ← 前端独立
       ↓
3. ChatView 保留 error code/fields      ← 前端独立
       ↓
4. StatusSlot 增强展示                  ← 前端独立
       ↓
5. DigestPayload.lastError 展示         ← 需约定形状后实施
       ↓
6. 测试覆盖                            ← 前端独立
```

**第 1 步完成后，2-6 可独立推进。** 在此之前，前端可在 `errorCopy.ts` 中预先补充文案，即使 slimapi 尚未返回这些 code，走兜底逻辑也不会更差。
