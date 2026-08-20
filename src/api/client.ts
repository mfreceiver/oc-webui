/**
 * Thin fetch wrapper for the oc-slimapi sidecar (v4-only).
 *
 * Wire contract notes (verified against oc-slimapi source):
 * - Wire-protocol version travels as the `?v=4` query parameter on every
 *   `/slimapi/**` HTTP/SSE request (v2 头 `X-Slimapi-Version` 已随 v2 车道移除).
 * - Structured error bodies are FLAT: `{"code": "<string>", ...fields}` —
 *   see src/oc_slimapi/errors.py (CodedHTTPException handler) and
 *   gzip_util.py:error_response. There is NO nested `{"error": {...}}`
 *   envelope on the wire (a defensive nested read is kept below anyway).
 *   Observed extra fields: `accepted` (version gate), `client`
 *   (version_incompatible), `retry_after` (transform_busy 503),
 *   `sessionID` (session_not_found 404).
 * - `Retry-After` response header (delta-seconds or HTTP-date) accompanies
 *   503 `transform_busy` / `sse_token_subscriber_limit`; transform_busy also
 *   repeats the value as a top-level `retry_after` body field.
 */

import { APP_VERSION } from '../version'

/** Access-log attribution headers (contract §7, additive). */
export const CLIENT_NAME = 'oc-webui'
export const CLIENT_VERSION = APP_VERSION

/** Error code used when `fetch` itself rejects (network unreachable etc.). */
export const NETWORK_ERROR_CODE = 'network_error'

/** §7/§8 error-code → client behaviour semantics.
 *  Lives here (not health.ts) to avoid a circular import;
 *  health.ts re-exports it for existing consumers. */
export type ErrorCodeSemantics = 'fail-closed' | 'retryable'

export const ERROR_CODE_SEMANTICS: Readonly<Record<string, ErrorCodeSemantics>> = Object.freeze({
  version_required: 'fail-closed',
  version_incompatible: 'fail-closed',
  transform_busy: 'retryable',
  sse_token_subscriber_limit: 'retryable',
})

/** Typed error for every non-2xx sidecar response and network failure. */
export class ApiError extends Error {
  readonly code: string
  readonly httpStatus: number
  /** Parsed from the `Retry-After` header (seconds; HTTP-date → delta),
   *  falling back to a numeric `retry_after` body field. */
  readonly retryAfterSeconds: number | undefined
  /** Remaining flat fields of the structured error body (sans `code`). */
  readonly fields: Readonly<Record<string, unknown>>

  constructor(init: {
    code: string
    message: string
    httpStatus: number
    retryAfterSeconds?: number
    fields?: Record<string, unknown>
  }) {
    super(init.message)
    this.name = 'ApiError'
    this.code = init.code
    this.httpStatus = init.httpStatus
    this.retryAfterSeconds = init.retryAfterSeconds
    this.fields = init.fields ?? {}
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

// F-017 死代码删除（2026-08 审计整改）：apiRequest/apiGet/mergeRequestHeaders/
// buildApiHeaders/RESERVED_HEADER_NAMES/ApiRequestOptions 已移除——生产请求面
// 走 endpoints.ts 内部裸 fetch（X-Client-Name/Version 归因头由该层拼装）。
// 错误映射统一入口 = apiErrorFromResponse。

// F-024 死代码删除（2026-08 审计整改）：withRetry/sleepSeconds/
// WithRetryOptions/DEFAULT_MAX_RETRIES/RETRY_WAIT_CAP_SECONDS 已移除——
// 生产零调用（错误语义经 ERROR_CODE_SEMANTICS → errorCopy 消费）。

// ---------------------------------------------------------------------------
// Structured error parsing
// ---------------------------------------------------------------------------

function pickErrorPayload(body: unknown): Record<string, unknown> | undefined {
  if (!isRecord(body)) return undefined
  // Sidecar wire shape (errors.py): flat {"code": ..., **fields}——
  // 嵌套 {"error": {code,…}} envelope 防御分支已随死代码删除（契约 §8.1 平面错误族）。
  if (typeof body['code'] === 'string') return body
  return undefined
}

function parseRetryAfterSeconds(raw: string | null): number | undefined {
  if (raw == null || raw.trim() === '') return undefined
  const trimmed = raw.trim()
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10)
  const asDate = Date.parse(trimmed)
  if (!Number.isNaN(asDate)) {
    return Math.max(0, Math.ceil((asDate - Date.now()) / 1000))
  }
  return undefined
}

/** Build the typed error for a non-2xx response (parses the flat error body). */
export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  const httpStatus = response.status
  // F4: Retry-After (header → body field fallback) is parsed BEFORE the
  // structure decision, so unstructured errors keep it too.
  const retryFromHeader = parseRetryAfterSeconds(response.headers.get('retry-after'))
  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  const retryFromBody =
    isRecord(body) && typeof body['retry_after'] === 'number' && Number.isFinite(body['retry_after'])
      ? body['retry_after']
      : undefined
  const retryAfterSeconds = retryFromHeader ?? retryFromBody

  const payload = pickErrorPayload(body)
  if (payload === undefined) {
    return new ApiError({
      code: `http_${httpStatus}`,
      message: `HTTP ${httpStatus}（无结构化错误体）`,
      httpStatus,
      retryAfterSeconds,
    })
  }
  const code = payload['code'] as string
  const fields: Record<string, unknown> = { ...payload }
  delete fields['code']
  const message =
    typeof payload['message'] === 'string' && payload['message'] !== ''
      ? payload['message']
      : `${code} (HTTP ${httpStatus})`
  return new ApiError({
    code,
    message,
    httpStatus,
    retryAfterSeconds,
    fields,
  })
}
