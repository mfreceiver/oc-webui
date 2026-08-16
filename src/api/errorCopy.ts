import { ApiError, ERROR_CODE_SEMANTICS } from './client'

const VERSION_GATE_CODES = new Set(['version_required', 'version_incompatible'])
const MALFORMED_RESPONSE_CODES = new Set([
  'thin_route_not_found',
  'malformed_response',
  'invalid_response',
])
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
    if (RETRYABLE_CODES.has(error.code)) {
      const retryAfter = error.retryAfterSeconds
      if (typeof retryAfter === 'number' && Number.isFinite(retryAfter)) {
        return `服务繁忙，稍后自动重试，约 ${retryAfter} 秒后重试`
      }
      return '服务繁忙，稍后自动重试'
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
