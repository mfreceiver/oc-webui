import { ApiError, ERROR_CODE_SEMANTICS } from './client'

const VERSION_GATE_CODES = new Set(['version_required', 'version_incompatible'])
const MALFORMED_RESPONSE_CODES = new Set([
  'malformed_response',
  'invalid_response',
])
/** v4 provider 端点新增错误码 → 固定 zh-CN 文案（Task 3 R3）。 */
const V4_PROVIDER_COPY: Record<string, string> = {
  method_not_applicable: '该方法在 v4 视图不适用',
  provider_upstream_malformed: '上游服务返回数据异常',
  provider_projection_limit: '响应超出安全投影上限',
  provider_quota_exceeded: '模型已到限额，请检查用量',
  provider_rate_limited: '请求过于频繁，请稍后重试',
  provider_model_overloaded: '模型当前负载较高',
  provider_context_length_exceeded: '上下文长度超出模型限制',
  provider_unauthorized: '模型 API 鉴权失败',
  provider_model_not_found: '模型不可用或不存在',
  provider_error: '调用失败，请稍后重试',
}

/**
 * F-023（2026-08 审计整改 B5）：契约错误码 → zh-CN 文案补全（对照审计
 * 24-§1 三列对照表的 14 个无映射契约码；语义依据 v4-contract §8/
 * v3-contract §4b.3/§5/§6 错误族——文案只描述事实与可行动作，不承诺自动
 * 重试（是否重试由调用点行为决定，见下方 retryable 注记））。
 */
const CONTRACT_CODE_COPY: Record<string, string> = {
  session_not_found: '会话不存在（可能已被删除或归属其它目录）',
  auxiliary_unavailable: '辅助索引暂不可用（服务端降级中），请稍后重试',
  invalid_cursor: '列表游标已失效，请刷新后重试',
  response_too_large: '服务响应超出大小上限',
  request_too_large: '请求超出大小上限',
  // expand 族五码（v3-contract §4b.3 / v4 §8.4 复用族）
  invalid_expand_category: '不支持的展开类目',
  expand_category_mismatch: '展开类目与目标层级不匹配，请刷新后重试',
  expand_target_not_found: '展开目标不存在（内容可能已更新），请刷新后重试',
  expand_source_too_large: '源消息超出可展开大小上限',
  expand_fragment_too_large: '内容超出可展开大小限制',
  // directory/file 族
  directory_not_allowed: '该请求不接受 directory 参数',
  invalid_file_path: '文件路径无效',
  // P5（批次④ file/raw）：上游信封畸形 → 裸读解码失败（upstream_unavailable 已有独立文案，不在此列）
  raw_decode_failed: '上游文件解码失败',
}

/** F-009：thin_route_not_found 语义=「sidecar 版本过旧未挂该路由 / 路由不存在」，
 * 与 malformed_response 的「响应形状异常」不同族——单列文案（与 health.ts
 * probeEndpoints 的同码译文语义一致），移出 MALFORMED_RESPONSE_CODES。 */
const THIN_ROUTE_NOT_FOUND = 'sidecar 版本过旧或路由不存在'

/** F-023：upstream_http_<N>（providers 3xx/4xx 转换路由映射族）——模板译码。 */
const UPSTREAM_HTTP_PREFIX = 'upstream_http_'

/** T9（ux-batch-d #5）：actions invoke 契约族错误码 → 固定 zh-CN 文案
 *  （429 节流 / 503 三态不可用 / 504 超时 / 409 确认缺失；文案只描述事实）。 */
const ACTION_ERROR_COPY: Record<string, string> = {
  action_throttled: '操作过于频繁，请稍后再试',
  action_disabled: '操作当前不可用',
  action_busy: '操作当前不可用',
  action_unavailable: '操作当前不可用',
  action_timeout: '操作执行超时',
  action_confirm_required: '需要确认后重试',
}

/** T9：action_* 错误码文案查询——非 action 码返回 null；契约族外的未知
 *  action_* 码按 httpStatus 档位（429/503/504/409）兜底，避免落「未知错误」。 */
export function actionErrorCopy(code: string, httpStatus?: number): string | null {
  if (code in ACTION_ERROR_COPY) {
    return ACTION_ERROR_COPY[code]
  }
  if (!code.startsWith('action_')) {
    return null
  }
  switch (httpStatus) {
    case 429:
      return '操作过于频繁，请稍后再试'
    case 503:
      return '操作当前不可用'
    case 504:
      return '操作执行超时'
    case 409:
      return '需要确认后重试'
    default:
      return null
  }
}

const RETRYABLE_CODES = new Set(
  Object.entries(ERROR_CODE_SEMANTICS)
    .filter(([, semantics]) => semantics === 'retryable')
    .map(([code]) => code),
)

/** 将 API/网络错误转换为面向用户的 zh-CN 文案。 */
export function errorCopy(error: unknown): string {
  if (error instanceof ApiError) {
    if (VERSION_GATE_CODES.has(error.code)) {
      return '版本不兼容，请检查 sidecar 版本'
    }
    // T3（v4-adoption R3）：v4 provider 三码——置于 retryable 之前，保证语义优先级。
    if (error.code in V4_PROVIDER_COPY) {
      return V4_PROVIDER_COPY[error.code]
    }
    // T9（ux-batch-d #5）：actions invoke 契约族（429/503/504/409）优先映射。
    const actionCopy = actionErrorCopy(error.code, error.httpStatus)
    if (actionCopy !== null) {
      return actionCopy
    }
    // F-023：契约码固定文案映射（14 码补全）。
    if (error.code in CONTRACT_CODE_COPY) {
      return CONTRACT_CODE_COPY[error.code]
    }
    // F-023：upstream_http_<N> 模板族。
    if (error.code.startsWith(UPSTREAM_HTTP_PREFIX)) {
      const status = error.code.slice(UPSTREAM_HTTP_PREFIX.length)
      return `上游服务返回错误（HTTP ${status}）`
    }
    // F-009：thin_route_not_found 单列（语义≠响应形状异常）。
    if (error.code === 'thin_route_not_found') {
      return THIN_ROUTE_NOT_FOUND
    }
    if (RETRYABLE_CODES.has(error.code)) {
      // F6：errorCopy 同时用于读（自动退避重试）与写（sendPrompt/abort/q/p 应答，不自动重试）
      // 调用点——文案不得承诺「自动重试」。是否自动重试由调用点行为决定，错误码层无从得知。
      const retryAfter = error.retryAfterSeconds
      if (typeof retryAfter === 'number' && Number.isFinite(retryAfter)) {
        return `服务繁忙，请稍后重试（建议 ${retryAfter} 秒后）`
      }
      return '服务繁忙，请稍后重试'
    }
    if (error.code === 'network_error') {
      return '网络不可达，请检查 tailnet 连接'
    }
    if (error.code === 'upstream_unavailable') {
      return '上游服务暂不可用'
    }
    if (MALFORMED_RESPONSE_CODES.has(error.code)) {
      return '服务响应异常'
    }
    return `发生未知错误：${String(error)}`
  }
  if (error instanceof Error) {
    return error.message
  }
  return `发生未知错误：${String(error)}`
}
