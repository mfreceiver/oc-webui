import { describe, expect, it } from 'vitest'

import { ApiError } from './client'
import { actionErrorCopy, errorCopy } from './errorCopy'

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

  it.each([
    ['provider_quota_exceeded', '模型已到限额，请检查用量'],
    ['provider_rate_limited', '请求过于频繁，请稍后重试'],
    ['provider_model_overloaded', '模型当前负载较高'],
    ['provider_context_length_exceeded', '上下文长度超出模型限制'],
    ['provider_unauthorized', '模型 API 鉴权失败'],
    ['provider_model_not_found', '模型不可用或不存在'],
    ['provider_error', '调用失败，请稍后重试'],
  ])('provider SSE %s 使用结构化用户文案', (code, copy) => {
    expect(errorCopy(new ApiError({ code, message: 'provider raw', httpStatus: 503 }))).toBe(copy)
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
    ['malformed_response', '服务响应异常'],
    ['invalid_response', '服务响应异常'],
  ])('%s 使用固定用户文案', (code, copy) => {
    expect(errorCopy(new ApiError({ code, message: 'raw', httpStatus: 500 }))).toBe(copy)
  })

  // F-009：thin_route_not_found 语义=「sidecar 版本过旧未挂该路由 / 路由不存在」，
  // 不再归 malformed_response 族（与 health.ts probeEndpoints 译文语义一致）。
  it('F-009 thin_route_not_found 单列「sidecar 版本过旧或路由不存在」', () => {
    expect(errorCopy(new ApiError({ code: 'thin_route_not_found', message: 'raw', httpStatus: 404 }))).toBe(
      'sidecar 版本过旧或路由不存在',
    )
  })

  // F-023（B5）：24-§1 三列对照表 14 个无映射契约码 → 每码至少一条映射断言。
  describe('F-023：契约错误码文案补全', () => {
    it.each([
      { httpStatus: 404, code: 'session_not_found', copy: '会话不存在（可能已被删除或归属其它目录）' },
      { httpStatus: 503, code: 'auxiliary_unavailable', copy: '辅助索引暂不可用（服务端降级中），请稍后重试' },
      { httpStatus: 400, code: 'invalid_cursor', copy: '列表游标已失效，请刷新后重试' },
      { httpStatus: 413, code: 'response_too_large', copy: '服务响应超出大小上限' },
      { httpStatus: 413, code: 'request_too_large', copy: '请求超出大小上限' },
      { httpStatus: 400, code: 'invalid_expand_category', copy: '不支持的展开类目' },
      { httpStatus: 400, code: 'expand_category_mismatch', copy: '展开类目与目标层级不匹配，请刷新后重试' },
      { httpStatus: 404, code: 'expand_target_not_found', copy: '展开目标不存在（内容可能已更新），请刷新后重试' },
      { httpStatus: 413, code: 'expand_source_too_large', copy: '源消息超出可展开大小上限' },
      { httpStatus: 413, code: 'expand_fragment_too_large', copy: '内容超出可展开大小限制' },
      { httpStatus: 400, code: 'directory_not_allowed', copy: '该请求不接受 directory 参数' },
      { httpStatus: 400, code: 'invalid_file_path', copy: '文件路径无效' },
    ])('$httpStatus $code → $copy', ({ httpStatus, code, copy }) => {
      expect(errorCopy(new ApiError({ code, message: `${code} (HTTP ${httpStatus})`, httpStatus }))).toBe(copy)
    })

    it.each([
      { status: '502', expected: '上游服务返回错误（HTTP 502）' },
      { status: '404', expected: '上游服务返回错误（HTTP 404）' },
      { status: '429', expected: '上游服务返回错误（HTTP 429）' },
    ])('F-023 upstream_http_$status 模板译码', ({ status, expected }) => {
      expect(
        errorCopy(new ApiError({ code: `upstream_http_${status}`, message: 'raw', httpStatus: 502 })),
      ).toBe(expected)
    })
  })

  // P5（批次④ file/raw）：raw_decode_failed 契约码文案（upstream_unavailable 已有固定文案，不动）。
  it('502 raw_decode_failed → 上游文件解码失败', () => {
    expect(
      errorCopy(new ApiError({ code: 'raw_decode_failed', message: 'raw', httpStatus: 502 })),
    ).toBe('上游文件解码失败')
  })

  // T9（ux-batch-d #5）：actions invoke 契约族 4 档错误码（429/503/504/409）→ 固定文案。
  describe('T9（ux-batch-d #5）：actions invoke 错误码文案', () => {
    it.each([
      { httpStatus: 429, code: 'action_throttled', copy: '操作过于频繁，请稍后再试' },
      { httpStatus: 503, code: 'action_disabled', copy: '操作当前不可用' },
      { httpStatus: 503, code: 'action_busy', copy: '操作当前不可用' },
      { httpStatus: 503, code: 'action_unavailable', copy: '操作当前不可用' },
      { httpStatus: 504, code: 'action_timeout', copy: '操作执行超时' },
      { httpStatus: 409, code: 'action_confirm_required', copy: '需要确认后重试' },
    ])('$httpStatus $code → $copy', ({ httpStatus, code, copy }) => {
      expect(errorCopy(new ApiError({ code, message: `${code} (HTTP ${httpStatus})`, httpStatus }))).toBe(copy)
    })

    it('actionErrorCopy：非 action 码返回 null（不劫持其它错误族）', () => {
      expect(actionErrorCopy('network_error', 0)).toBeNull()
      expect(actionErrorCopy('upstream_http_502', 502)).toBeNull()
    })

    it('actionErrorCopy：未知 action_* 码按 httpStatus 档位兜底', () => {
      expect(actionErrorCopy('action_new_code', 429)).toBe('操作过于频繁，请稍后再试')
      expect(actionErrorCopy('action_new_code', 503)).toBe('操作当前不可用')
      expect(actionErrorCopy('action_new_code', 504)).toBe('操作执行超时')
      expect(actionErrorCopy('action_new_code', 409)).toBe('需要确认后重试')
      expect(actionErrorCopy('action_new_code', 500)).toBeNull()
    })
  })

  it('非 ApiError 的 Error 返回原始 message', () => {
    expect(errorCopy(new Error('boom'))).toBe('boom')
  })

  it('其它值返回未知错误并附原始 String', () => {
    expect(errorCopy('raw failure')).toBe('发生未知错误：raw failure')
    expect(errorCopy(null)).toBe('发生未知错误：null')
  })
})
