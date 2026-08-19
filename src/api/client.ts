/**
 * Thin fetch wrapper for the oc-slimapi v2 sidecar.
 *
 * Wire contract notes (verified against oc-slimapi source):
 * - Every `/slimapi/**` request must carry the INTEGER wire-protocol version
 *   in `X-Slimapi-Version` (src/oc_slimapi/versioning.py: middleware compares
 *   it against `accepted_client_versions` [min, max]). Missing → 400
 *   `version_required`; out of range → 400 `version_incompatible`.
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

/** Wire-protocol version sent in `X-Slimapi-Version` (integer, not semver). */
export const SLIMAPI_PROTOCOL_VERSION = 2

/** Access-log attribution headers (contract §7, additive). */
export const CLIENT_NAME = 'oc-webui'
export const CLIENT_VERSION = APP_VERSION

/** Error code used when `fetch` itself rejects (network unreachable etc.). */
export const NETWORK_ERROR_CODE = 'network_error'

/** §7/§8 error-code → client behaviour semantics.
 *  Lives here (not health.ts) so `withRetry` can use it without a circular
 *  import; health.ts re-exports it for existing consumers. */
export type ErrorCodeSemantics = 'fail-closed' | 'retryable'

export const ERROR_CODE_SEMANTICS: Readonly<Record<string, ErrorCodeSemantics>> = Object.freeze({
  version_required: 'fail-closed',
  version_incompatible: 'fail-closed',
  transform_busy: 'retryable',
  sse_token_subscriber_limit: 'retryable',
})

/** Header names the client always owns — callers cannot override them (F2),
 *  matched case-insensitively. `X-Opencode-Directory` is intentionally NOT
 *  reserved: it is caller-supplied scope, not protocol identity. */
const RESERVED_HEADER_NAMES: readonly string[] = [
  'x-slimapi-version',
  'x-client-name',
  'x-client-version',
]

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

export interface ApiRequestOptions {
  /** Value for the `X-Opencode-Directory` scope header (skipped when falsy). */
  directory?: string
  /** Additional headers. Reserved protocol/attribution headers
   *  (X-Slimapi-Version / X-Client-Name / X-Client-Version) are stripped
   *  case-insensitively and always re-written by the client (F2). */
  headers?: Record<string, string>
  /** AbortSignal passthrough. */
  signal?: AbortSignal
}

/** Constant + optional-directory headers for every sidecar request. */
export function buildApiHeaders(opts: ApiRequestOptions = {}): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Slimapi-Version': String(SLIMAPI_PROTOCOL_VERSION),
    'X-Client-Name': CLIENT_NAME,
    'X-Client-Version': CLIENT_VERSION,
  }
  if (opts.directory) {
    headers['X-Opencode-Directory'] = opts.directory
  }
  return headers
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Constant headers merged with `opts.headers`, with reserved keys removed
 * case-insensitively (F2): protocol/attribution values always come from the
 * client constants, never from per-call headers.
 */
export function mergeRequestHeaders(opts: ApiRequestOptions = {}): Record<string, string> {
  const headers = buildApiHeaders(opts)
  for (const [name, value] of Object.entries(opts.headers ?? {})) {
    if (!RESERVED_HEADER_NAMES.includes(name.toLowerCase())) {
      headers[name] = value
    }
  }
  return headers
}

/**
 * GET a sidecar URL with the constant headers injected. Returns the raw
 * `Response` without throwing on HTTP error statuses (callers that need the
 * status — e.g. endpoint probing — use this; everyone else uses `apiGet`).
 * Only `fetch` rejections (network) throw, as `ApiError` `network_error`.
 */
export async function apiRequest(path: string, opts: ApiRequestOptions = {}): Promise<Response> {
  const headers = mergeRequestHeaders(opts)
  let response: Response
  try {
    response = await fetch(path, { method: 'GET', headers, signal: opts.signal })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw cause
    }
    const detail = cause instanceof Error ? `：${cause.message}` : ''
    throw new ApiError({
      code: NETWORK_ERROR_CODE,
      message: `网络请求失败 ${path}${detail}`,
      httpStatus: 0,
    })
  }
  return response
}

/** GET + JSON-decode, throwing a typed `ApiError` on non-2xx / network error. */
export async function apiGet<T>(path: string, opts: ApiRequestOptions = {}): Promise<T> {
  const response = await apiRequest(path, opts)
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as T
}

// ---------------------------------------------------------------------------
// Retry-After aware retry (mvp-plan.md §5, rev-gpt F3)
// ---------------------------------------------------------------------------

/** Max retries after the initial attempt (upper bound per plan). */
export const DEFAULT_MAX_RETRIES = 3
/** Upper bound for a single retry wait, whatever Retry-After advertises. */
export const RETRY_WAIT_CAP_SECONDS = 30

export interface WithRetryOptions {
  /** Aborting during the wait rejects immediately with an AbortError. */
  signal?: AbortSignal
  /** Max retries after the initial attempt (default 3). */
  maxRetries?: number
}

/**
 * Retry a GET around the §7 retryable codes (`transform_busy` /
 * `sse_token_subscriber_limit`) honouring `Retry-After`:
 *
 * - resolves with the first 2xx / 304 `Response`;
 * - when `fn` yields a non-2xx response (or rejects with an `ApiError`)
 *   whose code maps to `retryable` AND carries a `Retry-After`
 *   (`retryAfterSeconds` defined): waits `min(retryAfterSeconds, 30)`s and
 *   retries, at most 3 times;
 * - non-retryable codes, missing Retry-After, or exhausted budget rethrow
 *   the (parsed) `ApiError` as-is; non-ApiError rejections pass through.
 */
export async function withRetry(
  fn: () => Promise<Response>,
  opts: WithRetryOptions = {},
): Promise<Response> {
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES
  let attempt = 0
  for (;;) {
    let error: ApiError
    try {
      const response = await fn()
      if (response.ok || response.status === 304) return response
      error = await apiErrorFromResponse(response)
    } catch (thrown) {
      if (!(thrown instanceof ApiError)) throw thrown
      error = thrown
    }
    if (
      ERROR_CODE_SEMANTICS[error.code] !== 'retryable' ||
      error.retryAfterSeconds == null ||
      attempt >= maxRetries
    ) {
      throw error
    }
    await sleepSeconds(Math.min(error.retryAfterSeconds, RETRY_WAIT_CAP_SECONDS), opts.signal)
    attempt += 1
  }
}

/** Timer-based sleep that rejects immediately with AbortError on abort. */
function sleepSeconds(seconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, seconds * 1000)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// ---------------------------------------------------------------------------
// Structured error parsing
// ---------------------------------------------------------------------------

function pickErrorPayload(body: unknown): Record<string, unknown> | undefined {
  if (!isRecord(body)) return undefined
  // Sidecar wire shape (errors.py): flat {"code": ..., **fields}.
  if (typeof body['code'] === 'string') return body
  // Defensive only: tolerate a nested {"error": {code, ...}} envelope.
  const nested = body['error']
  if (isRecord(nested) && typeof nested['code'] === 'string') return nested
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
