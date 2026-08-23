import { ApiError } from './transport'

const MALFORMED_RESPONSE_CODES = new Set(['malformed_response', 'invalid_response'])
const RETRYABLE_CODES = new Set(['transform_busy', 'sse_token_subscriber_limit'])

const PROVIDER_COPY: Readonly<Record<string, string>> = {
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

const CONTRACT_CODE_COPY: Readonly<Record<string, string>> = {
  session_not_found: '会话不存在（可能已被删除或归属其它目录）',
  auxiliary_unavailable: '辅助索引暂不可用（服务端降级中），请稍后重试',
  invalid_cursor: '列表游标已失效，请刷新后重试',
  response_too_large: '服务响应超出大小上限',
  request_too_large: '请求超出大小上限',
  invalid_expand_category: '不支持的展开类目',
  expand_category_mismatch: '展开类目与目标层级不匹配，请刷新后重试',
  expand_target_not_found: '展开目标不存在（内容可能已更新），请刷新后重试',
  expand_source_too_large: '源消息超出可展开大小上限',
  expand_fragment_too_large: '内容超出可展开大小限制',
  directory_not_allowed: '该请求不接受 directory 参数',
  invalid_file_path: '文件路径无效',
  raw_decode_failed: '上游文件解码失败',
}

const ACTION_ERROR_COPY: Readonly<Record<string, string>> = {
  action_throttled: '操作过于频繁，请稍后再试',
  action_disabled: '操作当前不可用',
  action_busy: '操作当前不可用',
  action_unavailable: '操作当前不可用',
  action_timeout: '操作执行超时',
  action_confirm_required: '需要确认后重试',
}

export function actionErrorCopy(code: string, httpStatus?: number): string | null {
  const exact = ACTION_ERROR_COPY[code]
  if (exact !== undefined) return exact
  if (!code.startsWith('action_')) return null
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

export function apiErrorStatus(error: ApiError): number | undefined {
  return error.detail.kind === 'http' || error.detail.kind === 'envelope'
    ? error.detail.status
    : undefined
}

export function apiErrorCode(error: ApiError): string | undefined {
  return error.detail.kind === 'envelope' ? error.detail.code : undefined
}

function envelopeCopy(
  code: string,
  status: number,
  retryAfterSeconds: number | undefined,
): string {
  const provider = PROVIDER_COPY[code]
  if (provider !== undefined) return provider

  const action = actionErrorCopy(code, status)
  if (action !== null) return action

  const contract = CONTRACT_CODE_COPY[code]
  if (contract !== undefined) return contract

  if (code.startsWith('upstream_http_')) {
    return `上游服务返回错误（HTTP ${code.slice('upstream_http_'.length)}）`
  }
  if (RETRYABLE_CODES.has(code)) {
    return retryAfterSeconds === undefined
      ? '服务繁忙，请稍后重试'
      : `服务繁忙，请稍后重试（建议 ${retryAfterSeconds} 秒后）`
  }
  if (code === 'upstream_unavailable') return '上游服务暂不可用'
  if (MALFORMED_RESPONSE_CODES.has(code)) return '服务响应异常'
  return `发生未知错误：${code}`
}

/** 将 v5 transport/网络错误转换为面向用户的 zh-CN 文案。 */
export function errorCopy(error: unknown): string {
  if (error instanceof ApiError) {
    const { detail } = error
    if (detail.kind === 'network') return '网络不可达，请检查 tailnet 连接'
    if (detail.kind === 'decode') return '服务响应异常'
    if (detail.kind === 'envelope') {
      return envelopeCopy(detail.code, detail.status, detail.retryAfterSeconds)
    }
    return detail.status === 503 ? '上游服务暂不可用' : error.message
  }
  if (error instanceof Error) return error.message
  return `发生未知错误：${String(error)}`
}
