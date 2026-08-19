import { describe, expect, it } from 'vitest'

import { ApiError } from './client'
import { errorCopy } from './errorCopy'

describe('errorCopy', () => {
  describe('T3（v4-adoption R3）：v4 provider 三码文案', () => {
    it.each([
      { httpStatus: 405, code: 'method_not_applicable', copy: '该方法在 v4 视图不适用' },
      { httpStatus: 502, code: 'provider_upstream_malformed', copy: '上游服务返回数据异常' },
      { httpStatus: 413, code: 'provider_projection_limit', copy: '响应超出安全投影上限' },
    ])('$httpStatus $code → $copy', ({ httpStatus, code, copy }) => {
      expect(errorCopy(new ApiError({ code, message: `${code} (HTTP ${httpStatus})`, httpStatus }))).toBe(copy)
    })
  })

  it.each(['version_required', 'version_incompatible'])('版本门禁错误 %s 使用引导文案', (code) => {
    expect(errorCopy(new ApiError({ code, message: 'wire error', httpStatus: 400 }))).toContain(
      '版本不兼容，请检查 sidecar 版本',
    )
  })

  it.each(['transform_busy', 'sse_token_subscriber_limit'])('可重试错误 %s 使用繁忙文案', (code) => {
    expect(errorCopy(new ApiError({ code, message: 'busy', httpStatus: 503 }))).toBe(
      '服务繁忙，请稍后重试',
    )
    expect(
      errorCopy(new ApiError({ code, message: 'busy', httpStatus: 503, retryAfterSeconds: 3 })),
    ).toBe('服务繁忙，请稍后重试（建议 3 秒后）')
  })

  it.each([
    ['network_error', '网络不可达，请检查 tailnet 连接'],
    ['upstream_unavailable', '上游服务暂不可用'],
    ['thin_route_not_found', '服务响应异常'],
    ['malformed_response', '服务响应异常'],
    ['invalid_response', '服务响应异常'],
  ])('%s 使用固定用户文案', (code, copy) => {
    expect(errorCopy(new ApiError({ code, message: 'raw', httpStatus: 500 }))).toBe(copy)
  })

  it('非 ApiError 的 Error 返回原始 message', () => {
    expect(errorCopy(new Error('boom'))).toBe('boom')
  })

  it('其它值返回未知错误并附原始 String', () => {
    expect(errorCopy('raw failure')).toBe('发生未知错误：raw failure')
    expect(errorCopy(null)).toBe('发生未知错误：null')
  })
})
