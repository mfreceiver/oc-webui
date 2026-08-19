import { ApiError, ERROR_CODE_SEMANTICS } from './client'

const VERSION_GATE_CODES = new Set(['version_required', 'version_incompatible'])
const MALFORMED_RESPONSE_CODES = new Set([
  'thin_route_not_found',
  'malformed_response',
  'invalid_response',
])
/** v4 provider 端点新增错误码 → 固定 zh-CN 文案（Task 3 R3）。 */
const V4_PROVIDER_COPY: Record<string, string> = {
  method_not_applicable: '该方法在 v4 视图不适用',
  provider_upstream_malformed: '上游服务返回数据异常',
  provider_projection_limit: '响应超出安全投影上限',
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
