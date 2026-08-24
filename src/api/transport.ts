import { clientIdentityHeaders } from './clientIdentity'
import {
  cacheKey,
  lookup,
  peekGeneration,
  peekGlobalGeneration,
  store,
} from './cache'
import type { QueryEntry } from './contracts'

export type HttpMethod = 'GET' | 'POST'

/** Stable endpoint context attached to every normalized API failure (§8). */
export interface EndpointContext {
  method: HttpMethod
  path: string
  url: string
  directory?: string
}

/** Explicit per-call retry policy; no endpoint has hidden private retries (§8). */
export type RetryPolicy =
  | { kind: 'never' }
  | {
      kind: 'retry'
      maxAttempts: number
      retryNetwork: boolean
      statuses: readonly number[]
      delayMs?: number
    }

/** Explicit per-call cache policy (§6). */
export type CachePolicy = 'none' | 'etag'

export type ApiErrorDetail =
  | { kind: 'network'; endpoint: EndpointContext; cause: unknown }
  | {
      kind: 'http'
      endpoint: EndpointContext
      status: number
      statusText: string
      body?: string
      retryAfterSeconds?: number
    }
  | {
      kind: 'envelope'
      endpoint: EndpointContext
      status: number
      code: string
      message?: string
      envelope: Record<string, unknown>
      retryAfterSeconds?: number
    }
  | { kind: 'decode'; endpoint: EndpointContext; issue: string; cause?: unknown }

/** The sole typed error emitted by the v5 API boundary (§8). */
export class ApiError extends Error {
  readonly detail: ApiErrorDetail
  readonly kind: ApiErrorDetail['kind']
  readonly endpoint: EndpointContext

  constructor(detail: ApiErrorDetail) {
    const suffix = `${detail.endpoint.method} ${detail.endpoint.path}`
    const message =
      detail.kind === 'network'
        ? `网络请求失败：${suffix}`
        : detail.kind === 'http'
          ? `HTTP ${detail.status}：${suffix}`
          : detail.kind === 'envelope'
            ? `${detail.code}：${suffix}`
            : `响应解码失败：${suffix}（${detail.issue}）`
    super(message, detail.kind === 'network' || detail.kind === 'decode' ? { cause: detail.cause } : undefined)
    this.name = 'ApiError'
    this.detail = detail
    this.kind = detail.kind
    this.endpoint = detail.endpoint
  }
}

export type ResponseMode<T> =
  | { kind: 'json'; decode: (value: unknown, endpoint: EndpointContext) => T }
  | { kind: 'void' }
  | { kind: 'raw' }

/** Input to the single v5 request exit. Retry/cache are deliberately required (§1/§6/§8). */
export interface RequestSpec<T> {
  path: `/slimapi/${string}`
  method: HttpMethod
  directory?: string
  query?: readonly QueryEntry[]
  headers?: Readonly<Record<string, string>>
  body?: unknown
  signal?: AbortSignal
  retry: RetryPolicy
  cache: CachePolicy
  response: ResponseMode<T>
}

interface PreparedRequest<T> {
  spec: RequestSpec<T>
  endpoint: EndpointContext
  query: QueryEntry[]
  cacheKeyValue: string | null
}

function prepare<T>(spec: RequestSpec<T>): PreparedRequest<T> {
  const directory = spec.directory
  if (directory !== undefined && directory.trim() === '') {
    const endpoint: EndpointContext = { method: spec.method, path: spec.path, url: spec.path }
    throw new ApiError({ kind: 'decode', endpoint, issue: 'directory 必须为非空字符串' })
  }
  const query: QueryEntry[] = []
  for (const [name, value] of spec.query ?? []) {
    if (name === 'v') continue
    if (name === 'directory') {
      const endpoint: EndpointContext = { method: spec.method, path: spec.path, url: spec.path }
      throw new ApiError({ kind: 'decode', endpoint, issue: 'directory 必须经 spec.directory 单一入口传入' })
    }
    query.push([name, value])
  }
  query.push(['v', '4'])
  if (directory !== undefined) query.push(['directory', directory])
  const params = new URLSearchParams()
  for (const [name, value] of query) params.append(name, value)
  const url = `${spec.path}?${params.toString()}`
  const endpoint: EndpointContext = { method: spec.method, path: spec.path, url }
  if (directory !== undefined) endpoint.directory = directory
  const cacheQuery = query.filter(([name]) => name !== 'v' && name !== 'directory')
  const cacheKeyValue = spec.cache === 'etag' ? cacheKey(spec.path, cacheQuery, directory) : null
  return { spec, endpoint, query, cacheKeyValue }
}

function isAbort(error: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true || (error instanceof DOMException && error.name === 'AbortError')
}

function retryDelay(policy: Extract<RetryPolicy, { kind: 'retry' }>, signal?: AbortSignal): Promise<void> {
  const delay = policy.delayMs ?? 0
  signal?.throwIfAborted()
  if (delay <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delay)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}

function shouldRetryNetwork(policy: RetryPolicy, attempt: number): boolean {
  return policy.kind === 'retry' && policy.retryNetwork && attempt < policy.maxAttempts
}

function shouldRetryStatus(policy: RetryPolicy, attempt: number, status: number): boolean {
  return policy.kind === 'retry' && attempt < policy.maxAttempts && policy.statuses.includes(status)
}

function parseRetryAfterSeconds(raw: string | null): number | undefined {
  if (raw === null) return undefined
  const value = raw.trim()
  if (value === '') return undefined
  if (/^\d+$/.test(value)) {
    const seconds = Number(value)
    return Number.isSafeInteger(seconds) ? seconds : undefined
  }
  if (/^[+-]/.test(value) || /^\d/.test(value)) return undefined
  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) return undefined
  const delayMs = timestamp - Date.now()
  return delayMs < 0 ? undefined : Math.ceil(delayMs / 1_000)
}

async function decodeErrorResponse(response: Response, endpoint: EndpointContext): Promise<ApiError> {
  const body = await response.text()
  const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('Retry-After'))
  if (body !== '') {
    try {
      const parsed: unknown = JSON.parse(body)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const envelope = parsed as Record<string, unknown>
        if (typeof envelope['code'] === 'string') {
          const detail: Extract<ApiErrorDetail, { kind: 'envelope' }> = {
            kind: 'envelope',
            endpoint,
            status: response.status,
            code: envelope['code'],
            envelope,
          }
          if (typeof envelope['message'] === 'string') detail.message = envelope['message']
          if (retryAfterSeconds !== undefined) detail.retryAfterSeconds = retryAfterSeconds
          return new ApiError(detail)
        }
      }
    } catch {
      // Non-JSON HTTP failures remain HTTP failures; the body is retained below.
    }
  }
  const detail: Extract<ApiErrorDetail, { kind: 'http' }> = {
    kind: 'http',
    endpoint,
    status: response.status,
    statusText: response.statusText,
  }
  if (body !== '') detail.body = body
  if (retryAfterSeconds !== undefined) detail.retryAfterSeconds = retryAfterSeconds
  return new ApiError(detail)
}

async function parseSuccess<T>(response: Response, prepared: PreparedRequest<T>): Promise<T> {
  const { response: mode } = prepared.spec
  if (mode.kind === 'raw') return response as T
  if (mode.kind === 'void') return undefined as T
  let body: string
  try {
    body = await response.text()
  } catch (cause) {
    if (isAbort(cause, prepared.spec.signal)) throw cause
    throw new ApiError({ kind: 'network', endpoint: prepared.endpoint, cause })
  }
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch (cause) {
    throw new ApiError({ kind: 'decode', endpoint: prepared.endpoint, issue: '成功响应不是合法 JSON', cause })
  }
  try {
    return mode.decode(payload, prepared.endpoint)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError({ kind: 'decode', endpoint: prepared.endpoint, issue: 'decoder 抛出非 ApiError', cause: error })
  }
}

async function fetchAttempt<T>(
  prepared: PreparedRequest<T>,
  validator: string | null,
): Promise<Response> {
  const { spec, endpoint } = prepared
  const headers = new Headers(clientIdentityHeaders())
  for (const [name, value] of Object.entries(spec.headers ?? {})) headers.set(name, value)
  if (spec.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (validator !== null) headers.set('If-None-Match', validator)
  const init: RequestInit = { method: spec.method, headers }
  if (spec.signal !== undefined) init.signal = spec.signal
  if (spec.body !== undefined) init.body = JSON.stringify(spec.body)
  try {
    return await fetch(endpoint.url, init)
  } catch (cause) {
    if (isAbort(cause, spec.signal)) throw cause
    throw new ApiError({ kind: 'network', endpoint, cause })
  }
}

/** Sole v5 request exit: selector/identity, errors, abort, retry, and ETag CAS are centralized. */
export async function request<T>(spec: RequestSpec<T>): Promise<T> {
  const prepared = prepare(spec)
  if (spec.cache === 'etag' && (spec.method !== 'GET' || spec.response.kind !== 'json')) {
    throw new ApiError({ kind: 'decode', endpoint: prepared.endpoint, issue: 'ETag cache 仅适用于 GET JSON 请求' })
  }
  const cacheKeyValue = prepared.cacheKeyValue
  const snapshot = cacheKeyValue === null ? null : lookup<T>(cacheKeyValue)
  const capturedGeneration = cacheKeyValue === null ? 0 : peekGeneration(cacheKeyValue)
  const capturedGlobalGeneration = cacheKeyValue === null ? 0 : peekGlobalGeneration()
  let validator = snapshot?.etag ?? null
  let unsolicited304Retried = false
  let attempt = 1

  for (;;) {
    spec.signal?.throwIfAborted()
    let response: Response
    try {
      response = await fetchAttempt(prepared, validator)
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'network' && shouldRetryNetwork(spec.retry, attempt)) {
        attempt += 1
        await retryDelay(spec.retry as Extract<RetryPolicy, { kind: 'retry' }>, spec.signal)
        continue
      }
      throw error
    }

    if (response.status === 304) {
      if (snapshot !== null) return snapshot.body
      if (!unsolicited304Retried) {
        unsolicited304Retried = true
        validator = null
        continue
      }
    }
    if (!response.ok) {
      if (shouldRetryStatus(spec.retry, attempt, response.status)) {
        attempt += 1
        await retryDelay(spec.retry as Extract<RetryPolicy, { kind: 'retry' }>, spec.signal)
        continue
      }
      throw await decodeErrorResponse(response, prepared.endpoint)
    }
    let decoded: T
    try {
      decoded = await parseSuccess(response, prepared)
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'network' && shouldRetryNetwork(spec.retry, attempt)) {
        attempt += 1
        await retryDelay(spec.retry as Extract<RetryPolicy, { kind: 'retry' }>, spec.signal)
        continue
      }
      throw error
    }
    if (cacheKeyValue !== null) {
      const etag = response.headers.get('ETag')
      if (etag !== null && etag !== '') {
        store(cacheKeyValue, etag, decoded, capturedGeneration, capturedGlobalGeneration)
      }
    }
    return decoded
  }
}
