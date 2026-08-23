import { describe, expect, it } from 'vitest'

import { actionErrorCopy, errorCopy } from './errorCopy'
import { ApiError } from './transport'

function envelope(code: string, status = 500, retryAfterSeconds?: number): ApiError {
  return new ApiError({
    kind: 'envelope',
    endpoint: { method: 'GET', path: '/slimapi/test', url: '/slimapi/test?v=4' },
    status,
    code,
    envelope: {},
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  })
}

describe('errorCopy', () => {
  it.each([
    ['provider_quota_exceeded', '模型已到限额，请检查用量'],
    ['provider_rate_limited', '请求过于频繁，请稍后重试'],
    ['session_not_found', '会话不存在（可能已被删除或归属其它目录）'],
    ['raw_decode_failed', '上游文件解码失败'],
    ['malformed_response', '服务响应异常'],
  ])('%s 使用固定用户文案', (code, copy) => {
    expect(errorCopy(envelope(code))).toBe(copy)
  })

  it('保留 retry-after 提示', () => {
    expect(errorCopy(envelope('transform_busy', 503, 3))).toBe('服务繁忙，请稍后重试（建议 3 秒后）')
  })

  it('映射 transport 网络、解码与 HTTP 错误', () => {
    expect(errorCopy(new ApiError({
      kind: 'network',
      endpoint: { method: 'GET', path: '/slimapi/test', url: '/slimapi/test?v=4' },
      cause: new Error('offline'),
    }))).toBe('网络不可达，请检查 tailnet 连接')
    expect(errorCopy(new ApiError({
      kind: 'decode',
      endpoint: { method: 'GET', path: '/slimapi/test', url: '/slimapi/test?v=4' },
      issue: 'bad shape',
    }))).toBe('服务响应异常')
    expect(errorCopy(new ApiError({
      kind: 'http',
      endpoint: { method: 'GET', path: '/slimapi/test', url: '/slimapi/test?v=4' },
      status: 503,
      statusText: 'Unavailable',
    }))).toBe('上游服务暂不可用')
  })

  it('actionErrorCopy 仅处理 action 错误族', () => {
    expect(actionErrorCopy('action_new_code', 429)).toBe('操作过于频繁，请稍后再试')
    expect(actionErrorCopy('network_error', 0)).toBeNull()
  })

  it('非 ApiError 保留原始错误信息', () => {
    expect(errorCopy(new Error('boom'))).toBe('boom')
    expect(errorCopy('raw failure')).toBe('发生未知错误：raw failure')
  })
})
