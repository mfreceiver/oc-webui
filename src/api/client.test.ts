import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_VERSION } from '../version'
import {
  apiGet,
  ApiError,
  buildApiHeaders,
  CLIENT_NAME,
  CLIENT_VERSION,
  ERROR_CODE_SEMANTICS,
  SLIMAPI_PROTOCOL_VERSION,
  withRetry,
} from './client'
import type { HealthResponse } from './health'
import { checkVersionGate, compareVersions, getHealth, probeEndpoints, versionGateFromApiError } from './health'
import { V3_WIRE_VERSION } from './protocol'

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

function busyResponse(retryAfter: number | string): Response {
  return jsonResponse(
    { code: 'transform_busy', retry_after: 2 },
    { status: 503, headers: { 'content-type': 'application/json', 'retry-after': String(retryAfter) } },
  )
}

function notModified(): Response {
  // 304 is a null-body status: Response constructor forbids a body.
  return new Response(null, { status: 304 })
}

function makeHealth(accepted: number[], apiVersion = 2): HealthResponse {
  return {
    slimapi_contract: 2,
    sidecar: { ok: true, version: '1.0.0' },
    server: { api_version: apiVersion, accepted_client_versions: accepted },
    schema: { degraded: false, version: apiVersion, clientMin: accepted[0], clientMax: accepted[1] },
    features: { tokenStream: true },
  }
}

const asHealth = (value: unknown): HealthResponse => value as HealthResponse

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('header injection', () => {
  it('uses the formal V3 application release version', () => {
    expect(CLIENT_VERSION).toBe(APP_VERSION)
  })

  it('sends the constant protocol + attribution headers', async () => {
    const captured: Headers[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        captured.push(new Headers(init?.headers))
        return jsonResponse({ ok: true })
      }),
    )
    await apiGet('/slimapi/health')
    expect(captured).toHaveLength(1)
    const headers = captured[0]
    expect(headers.get('x-slimapi-version')).toBe(String(SLIMAPI_PROTOCOL_VERSION))
    expect(headers.get('x-client-name')).toBe(CLIENT_NAME)
    expect(headers.get('x-client-version')).toBe(CLIENT_VERSION)
    expect(headers.get('x-opencode-directory')).toBeNull()
  })

  it('appends X-Opencode-Directory when directory is given', async () => {
    const captured: Headers[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        captured.push(new Headers(init?.headers))
        return jsonResponse([])
      }),
    )
    await apiGet('/slimapi/sessions', { directory: '/home/mar/work/x' })
    expect(captured[0].get('x-opencode-directory')).toBe('/home/mar/work/x')
    // constants still present alongside the scope header
    expect(captured[0].get('x-slimapi-version')).toBe(String(SLIMAPI_PROTOCOL_VERSION))
  })

  it('buildApiHeaders skips the directory header for empty/undefined', () => {
    expect(buildApiHeaders()).not.toHaveProperty('X-Opencode-Directory')
    expect(buildApiHeaders({ directory: '' })).not.toHaveProperty('X-Opencode-Directory')
    expect(buildApiHeaders({ directory: '/a' })['X-Opencode-Directory']).toBe('/a')
  })
})

describe('reserved header protection (F2)', () => {
  it('ignores opts.headers overriding reserved headers (exact + lowercase names)', async () => {
    const captured: Headers[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        captured.push(new Headers(init?.headers))
        return jsonResponse({ ok: true })
      }),
    )
    await apiGet('/slimapi/health', {
      headers: {
        'X-Slimapi-Version': '9',
        'x-client-name': 'evil-client',
        'x-client-version': '9.9.9',
        'X-Custom-Extra': 'keep-me',
      },
    })
    const headers = captured[0]
    expect(headers.get('x-slimapi-version')).toBe(String(SLIMAPI_PROTOCOL_VERSION))
    expect(headers.get('x-client-name')).toBe(CLIENT_NAME)
    expect(headers.get('x-client-version')).toBe(CLIENT_VERSION)
    expect(headers.get('x-custom-extra')).toBe('keep-me')
  })

  it('ignores reserved-header overrides across case variants', async () => {
    const captured: Headers[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        captured.push(new Headers(init?.headers))
        return jsonResponse({ ok: true })
      }),
    )
    await apiGet('/slimapi/health', {
      headers: {
        'X-SLIMAPI-VERSION': '9',
        'X-Client-Name': 'evil',
        'X-CLIENT-VERSION': '0.0.1',
      },
    })
    expect(captured[0].get('x-slimapi-version')).toBe(String(SLIMAPI_PROTOCOL_VERSION))
    expect(captured[0].get('x-client-name')).toBe(CLIENT_NAME)
    expect(captured[0].get('x-client-version')).toBe(CLIENT_VERSION)
  })

  it('does not strip X-Opencode-Directory passed via opts.headers (not reserved)', async () => {
    const captured: Headers[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        captured.push(new Headers(init?.headers))
        return jsonResponse({ ok: true })
      }),
    )
    await apiGet('/slimapi/sessions', { headers: { 'X-Opencode-Directory': '/from-headers' } })
    expect(captured[0].get('x-opencode-directory')).toBe('/from-headers')
  })
})

describe('structured error parsing (flat sidecar body)', () => {
  it('throws ApiError carrying code / httpStatus / extra fields', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { code: 'version_incompatible', client: 3, accepted: [2, 2] },
          { status: 400 },
        ),
      ),
    )
    const thrown = await apiGet('/slimapi/health').catch((e: unknown) => e)
    expect(thrown).toBeInstanceOf(ApiError)
    const err = thrown as ApiError
    expect(err.code).toBe('version_incompatible')
    expect(err.httpStatus).toBe(400)
    expect(err.fields['client']).toBe(3)
    expect(err.fields['accepted']).toEqual([2, 2])
  })

  it('falls back to a generic code when the body has no structured code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse('plain text', { status: 502 })))
    const err = (await apiGet('/x').catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('http_502')
    expect(err.httpStatus).toBe(502)
  })

  it('prefers a message field when the body provides one', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ code: 'upstream_unavailable', message: 'boom' }, { status: 503 })),
    )
    const err = (await apiGet('/x').catch((e: unknown) => e)) as ApiError
    expect(err.message).toBe('boom')
  })
})

describe('Retry-After parsing', () => {
  it('parses integer delta-seconds from the header', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { code: 'transform_busy', retry_after: 2 },
          { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '7' } },
        ),
      ),
    )
    const err = (await apiGet('/x').catch((e: unknown) => e)) as ApiError
    expect(err.code).toBe('transform_busy')
    expect(err.retryAfterSeconds).toBe(7)
  })

  it('falls back to the body retry_after field when the header is absent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ code: 'transform_busy', retry_after: 2 }, { status: 503 })),
    )
    const err = (await apiGet('/x').catch((e: unknown) => e)) as ApiError
    expect(err.retryAfterSeconds).toBe(2)
  })

  it('parses an HTTP-date Retry-After into a non-negative delta', async () => {
    const target = new Date(Date.now() + 5000).toUTCString()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { code: 'sse_token_subscriber_limit' },
          { status: 503, headers: { 'content-type': 'application/json', 'retry-after': target } },
        ),
      ),
    )
    const err = (await apiGet('/x').catch((e: unknown) => e)) as ApiError
    expect(err.retryAfterSeconds).toBeGreaterThanOrEqual(4)
    expect(err.retryAfterSeconds).toBeLessThanOrEqual(6)
  })

  it('yields undefined for a malformed Retry-After and no body field', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { code: 'transform_busy' },
          { status: 503, headers: { 'content-type': 'application/json', 'retry-after': 'soon' } },
        ),
      ),
    )
    const err = (await apiGet('/x').catch((e: unknown) => e)) as ApiError
    expect(err.retryAfterSeconds).toBeUndefined()
  })
})

describe('Retry-After preserved on unstructured errors (F4)', () => {
  it('keeps the Retry-After header when the body is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('oops, not json', {
            status: 503,
            headers: { 'retry-after': '5' },
          }),
      ),
    )
    const err = (await apiGet('/x').catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('http_503')
    expect(err.httpStatus).toBe(503)
    expect(err.retryAfterSeconds).toBe(5)
  })

  it('keeps a zero Retry-After on an empty unstructured body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 502, headers: { 'retry-after': '0' } })),
    )
    const err = (await apiGet('/x').catch((e: unknown) => e)) as ApiError
    expect(err.code).toBe('http_502')
    expect(err.retryAfterSeconds).toBe(0)
  })

  it('falls back to body retry_after when the header is malformed (unstructured path order)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { code: 'transform_busy', retry_after: 2 },
          { status: 503, headers: { 'content-type': 'application/json', 'retry-after': 'soon' } },
        ),
      ),
    )
    const err = (await apiGet('/x').catch((e: unknown) => e)) as ApiError
    expect(err.code).toBe('transform_busy')
    expect(err.retryAfterSeconds).toBe(2)
  })
})

describe('network error mapping', () => {
  it('maps a fetch rejection to ApiError network_error with httpStatus 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed')
      }),
    )
    const err = (await apiGet('/slimapi/health').catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('network_error')
    expect(err.httpStatus).toBe(0)
  })
})

describe('version gate', () => {
  it('passes when the client version is exactly min and max (inclusive bounds)', () => {
    expect(checkVersionGate(makeHealth([2, 2]), 2).status).toBe('pass')
    expect(checkVersionGate(makeHealth([2, 4]), 2).status).toBe('pass')
    expect(checkVersionGate(makeHealth([2, 4]), 4).status).toBe('pass')
    expect(checkVersionGate(makeHealth([1, 2]), 1).status).toBe('pass')
  })

  it('fails outside the accepted range (below min / above max)', () => {
    expect(checkVersionGate(makeHealth([2, 2]), 1).status).toBe('fail')
    expect(checkVersionGate(makeHealth([2, 2]), 3).status).toBe('fail')
    expect(checkVersionGate(makeHealth([2, 4]), 5).status).toBe('fail')
    expect(checkVersionGate(makeHealth([2, 4]), 1).reason).toContain('低于')
    expect(checkVersionGate(makeHealth([2, 4]), 5).reason).toContain('高于')
  })

  it('defaults to the constant wire protocol version (2)', () => {
    expect(checkVersionGate(makeHealth([2, 2])).status).toBe('pass')
    expect(checkVersionGate(makeHealth([3, 4])).status).toBe('fail')
  })

  it('uses selectedWireVersion=3 against the accepted [2,3] interval', () => {
    expect(checkVersionGate(makeHealth([2, 3]), 3).status).toBe('pass')
  })

  it('keeps the legacy v2 gate at client wire version 2', () => {
    expect(checkVersionGate(makeHealth([2, 2]), 2).status).toBe('pass')
  })

  it('fails closed on a malformed health response', () => {
    const broken = asHealth({ ...makeHealth([2, 2]), server: { api_version: 2 } })
    expect(checkVersionGate(broken).status).toBe('fail')
  })

  it('compares mixed int / dotted-string versions numerically', () => {
    expect(compareVersions(2, '2')).toBe(0)
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0)
    expect(compareVersions('0.1.0', '0.2.0')).toBeLessThan(0)
    expect(compareVersions('1.2.3', '1.10.0')).toBeLessThan(0)
    expect(compareVersions(3, '2.9.9')).toBeGreaterThan(0)
    expect(checkVersionGate(makeHealth([2, 2]), '2').status).toBe('pass')
  })
})

describe('version gate runtime validation (F1) — fail-closed on malformed health', () => {
  it('rejects a health that only carries server.accepted_client_versions', () => {
    const gate = checkVersionGate(asHealth({ server: { accepted_client_versions: [2, 2] } }))
    expect(gate.status).toBe('fail')
    expect(gate.reason).toContain('api_version')
  })

  it('rejects non-integer bounds: string "2", NaN, Infinity', () => {
    for (const bad of ['2', Number.NaN, Number.POSITIVE_INFINITY, null, true]) {
      const gate = checkVersionGate(
        asHealth({ ...makeHealth([2, 2]), server: { api_version: 2, accepted_client_versions: [bad, 2] } }),
      )
      expect(gate.status, `bound=${String(bad)}`).toBe('fail')
      expect(gate.reason).toContain('非有限整数')
    }
  })

  it('rejects accepted_client_versions shorter than 2 entries', () => {
    const gate = checkVersionGate(
      asHealth({ ...makeHealth([2, 2]), server: { api_version: 2, accepted_client_versions: [2] } }),
    )
    expect(gate.status).toBe('fail')
    expect(gate.reason).toContain('长度不足')
  })

  it('rejects accepted_client_versions that is not an array', () => {
    const gate = checkVersionGate(
      asHealth({ ...makeHealth([2, 2]), server: { api_version: 2, accepted_client_versions: '2-2' } }),
    )
    expect(gate.status).toBe('fail')
    expect(gate.reason).toContain('不是数组')
  })

  it('rejects min > max', () => {
    const gate = checkVersionGate(makeHealth([4, 2]))
    expect(gate.status).toBe('fail')
    expect(gate.reason).toContain('min 4 > max 2')
  })

  it('rejects sidecar.ok = false (self-reported unhealthy)', () => {
    const gate = checkVersionGate(asHealth({ ...makeHealth([2, 2]), sidecar: { ok: false, version: '1.0.0' } }))
    expect(gate.status).toBe('fail')
    expect(gate.reason).toContain('不健康')
  })

  it('rejects a missing sidecar object', () => {
    const gate = checkVersionGate(asHealth({ ...makeHealth([2, 2]), sidecar: undefined }))
    expect(gate.status).toBe('fail')
    expect(gate.reason).toContain('sidecar')
  })

  it('rejects a health that is not an object (null / array / string)', () => {
    for (const bad of [null, [], 'nope', 42]) {
      const gate = checkVersionGate(asHealth(bad))
      expect(gate.status, `health=${JSON.stringify(bad)}`).toBe('fail')
      expect(gate.reason).toContain('不是 JSON 对象')
    }
  })

  it('rejects a missing/invalid api_version (undefined / empty string / NaN)', () => {
    for (const bad of [undefined, '', '   ', Number.NaN]) {
      const gate = checkVersionGate(
        asHealth({ ...makeHealth([2, 2]), server: { api_version: bad, accepted_client_versions: [2, 2] } }),
      )
      expect(gate.status, `api_version=${String(bad)}`).toBe('fail')
      expect(gate.reason).toContain('api_version')
    }
  })

  it('passes a fully valid health (sanity against over-strict validation)', () => {
    const gate = checkVersionGate(makeHealth([2, 2]))
    expect(gate.status).toBe('pass')
    expect(gate.accepted).toEqual([2, 2])
  })
})

describe('version gate from ApiError / semantics table', () => {
  it('maps version_required / version_incompatible to fail-closed', () => {
    expect(ERROR_CODE_SEMANTICS['version_required']).toBe('fail-closed')
    expect(ERROR_CODE_SEMANTICS['version_incompatible']).toBe('fail-closed')
    const err = new ApiError({
      code: 'version_required',
      message: 'version_required (HTTP 400)',
      httpStatus: 400,
      fields: { accepted: [2, 2] },
    })
    const gate = versionGateFromApiError(err)
    expect(gate?.status).toBe('fail')
    expect(gate?.accepted).toEqual([2, 2])
  })

  it('returns null for non-version errors and maps retryable codes', () => {
    expect(
      versionGateFromApiError(
        new ApiError({ code: 'transform_busy', message: 'x', httpStatus: 503, retryAfterSeconds: 2 }),
      ),
    ).toBeNull()
    expect(ERROR_CODE_SEMANTICS['transform_busy']).toBe('retryable')
    expect(ERROR_CODE_SEMANTICS['sse_token_subscriber_limit']).toBe('retryable')
  })
})

describe('withRetry (F3)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries a retryable error honouring Retry-After, then resolves on success', async () => {
    const fn = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(busyResponse(1))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
    const promise = withRetry(fn)
    await vi.advanceTimersByTimeAsync(0)
    expect(fn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    const response = await promise
    expect(fn).toHaveBeenCalledTimes(2)
    expect(response.ok).toBe(true)
  })

  it('does not retry before the full Retry-After delay has elapsed', async () => {
    const fn = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(busyResponse(2))
      .mockResolvedValue(jsonResponse({ ok: true }))
    const promise = withRetry(fn).then(
      (r) => r.status,
      () => 'rejected',
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(fn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1999)
    expect(fn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fn).toHaveBeenCalledTimes(2)
    await expect(promise).resolves.toBe(200)
  })

  it('gives up after 3 retries and throws the last ApiError', async () => {
    const fn = vi.fn<() => Promise<Response>>(async () => busyResponse(1))
    const promise = withRetry(fn).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(10_000)
    const err = (await promise) as ApiError
    expect(fn).toHaveBeenCalledTimes(4) // 1 initial + 3 retries
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('transform_busy')
    expect(err.httpStatus).toBe(503)
  })

  it('caps a single retry wait at 30 seconds regardless of Retry-After', async () => {
    const fn = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(busyResponse(60))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
    const promise = withRetry(fn)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(fn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await promise
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('rejects with AbortError immediately when the signal fires during the wait', async () => {
    const controller = new AbortController()
    const fn = vi.fn<() => Promise<Response>>().mockResolvedValue(busyResponse(1))
    const promise = withRetry(fn, { signal: controller.signal }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(0)
    expect(fn).toHaveBeenCalledTimes(1)
    controller.abort()
    const err = (await promise) as DOMException
    expect(fn).toHaveBeenCalledTimes(1)
    expect(err).toBeInstanceOf(DOMException)
    expect(err.name).toBe('AbortError')
  })

  it('does not retry non-retryable codes even with Retry-After', async () => {
    const fn = vi.fn<() => Promise<Response>>(async () =>
      jsonResponse(
        { code: 'upstream_unavailable' },
        { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '1' } },
      ),
    )
    const err = (await withRetry(fn).catch((e: unknown) => e)) as ApiError
    expect(fn).toHaveBeenCalledTimes(1)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('upstream_unavailable')
  })

  it('does not retry a retryable code without any Retry-After', async () => {
    const fn = vi.fn<() => Promise<Response>>(async () =>
      jsonResponse({ code: 'transform_busy' }, { status: 503 }),
    )
    const err = (await withRetry(fn).catch((e: unknown) => e)) as ApiError
    expect(fn).toHaveBeenCalledTimes(1)
    expect(err.code).toBe('transform_busy')
    expect(err.retryAfterSeconds).toBeUndefined()
  })

  it('retries when fn itself rejects with a retryable ApiError', async () => {
    const fn = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(
        new ApiError({ code: 'transform_busy', message: 'busy', httpStatus: 503, retryAfterSeconds: 1 }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
    const promise = withRetry(fn)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1000)
    const response = await promise
    expect(fn).toHaveBeenCalledTimes(2)
    expect(response.ok).toBe(true)
  })

  it('passes network_error through without retrying', async () => {
    const fn = vi.fn<() => Promise<Response>>().mockRejectedValue(
      new ApiError({ code: 'network_error', message: 'net down', httpStatus: 0 }),
    )
    const err = (await withRetry(fn).catch((e: unknown) => e)) as ApiError
    expect(fn).toHaveBeenCalledTimes(1)
    expect(err.code).toBe('network_error')
  })
})

describe('probeEndpoints capability gate', () => {
  it('fails closed only on 404 thin_route_not_found; warns otherwise', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === '/slimapi/directories') return jsonResponse({ items: [] })
        if (url === '/slimapi/questions') return notModified()
        if (url === '/slimapi/permissions')
          return jsonResponse({ code: 'transform_busy', retry_after: 2 }, { status: 503 })
        if (url === '/slimapi/command')
          return jsonResponse({ code: 'thin_route_not_found' }, { status: 404 })
        if (url === '/slimapi/agent') throw new TypeError('fetch failed')
        throw new Error(`unexpected url ${url}`)
      }),
    )
    const outcome = await probeEndpoints()
    expect(outcome.ok).toBe(false)
    const byPath = new Map(outcome.results.map((r) => [r.path, r]))
    expect(outcome.results).toHaveLength(5)
    expect(byPath.get('/slimapi/directories')?.status).toBe('ok')
    expect(byPath.get('/slimapi/directories')?.httpStatus).toBe(200)
    expect(byPath.get('/slimapi/questions')?.status).toBe('ok')
    expect(byPath.get('/slimapi/questions')?.httpStatus).toBe(304)
    expect(byPath.get('/slimapi/permissions')?.status).toBe('warn')
    expect(byPath.get('/slimapi/permissions')?.httpStatus).toBe(503)
    expect(byPath.get('/slimapi/command')?.status).toBe('fail')
    expect(byPath.get('/slimapi/command')?.errorCode).toBe('thin_route_not_found')
    expect(byPath.get('/slimapi/agent')?.status).toBe('warn')
    expect(byPath.get('/slimapi/agent')?.detail).toContain('网络不通')
  })

  it('passes when all five endpoints are reachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ items: [] })))
    const outcome = await probeEndpoints()
    expect(outcome.ok).toBe(true)
    expect(outcome.results.every((r) => r.status === 'ok')).toBe(true)
  })

  it('treats a 404 with a different code as warn, not fail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === '/slimapi/command')
          return jsonResponse({ code: 'session_not_found' }, { status: 404 })
        return jsonResponse({ items: [] })
      }),
    )
    const outcome = await probeEndpoints()
    expect(outcome.ok).toBe(true)
    const command = outcome.results.find((r) => r.path === '/slimapi/command')
    expect(command?.status).toBe('warn')
    expect(command?.httpStatus).toBe(404)
  })
})

/* ------------------- F2: mode-parameterized health & probes ------------------- */

describe('getHealth / probeEndpoints mode parameterization (F2)', () => {
  interface Recorded {
    url: string
    headers: Record<string, string>
  }

  function installRecorder(respond: (url: string) => Response | Promise<Response>): Recorded[] {
    const calls: Recorded[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input)
        calls.push({ url, headers: (init?.headers as Record<string, string> | undefined) ?? {} })
        return await respond(url)
      }),
    )
    return calls
  }

  const headerOf = (c: Recorded, lower: string): string | undefined => {
    const hit = Object.keys(c.headers).find((k) => k.toLowerCase() === lower)
    return hit === undefined ? undefined : c.headers[hit]
  }

  it('getHealth() 缺省 v2：无 query，头含 X-Slimapi-Version: 2', async () => {
    const calls = installRecorder(() => jsonResponse(makeHealth([2, 2])))
    const health = await getHealth()
    expect(health.server.api_version).toBe(2)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('/slimapi/health')
    expect(headerOf(calls[0], 'x-slimapi-version')).toBe('2')
    expect(headerOf(calls[0], 'x-client-name')).toBe(CLIENT_NAME)
  })

  it("getHealth('v3')：URL ?v=3，零版本头，X-Client-* 照发；v3 视图 [2,3] 可过门闩", async () => {
    const calls = installRecorder(() => jsonResponse(makeHealth([2, 3], 3)))
    const health = await getHealth('v3')
    expect(health.server.api_version).toBe(3)
    expect(health.server.accepted_client_versions).toEqual([2, 3])
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('/slimapi/health?v=3')
    expect(headerOf(calls[0], 'x-slimapi-version')).toBeUndefined()
    expect(headerOf(calls[0], 'x-client-name')).toBe(CLIENT_NAME)
    expect(headerOf(calls[0], 'x-client-version')).toBe(CLIENT_VERSION)
    // v3 视图 + V3_WIRE_VERSION 门闩：pass
    expect(checkVersionGate(health, V3_WIRE_VERSION).status).toBe('pass')
  })

  it("getHealth('v3') 非 2xx → ApiError（结构化错误体解析）", async () => {
    installRecorder(() => jsonResponse({ code: 'transform_busy', retry_after: 2 }, { status: 503 }))
    const err = (await getHealth('v3').catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('transform_busy')
    expect(err.httpStatus).toBe(503)
    expect(err.retryAfterSeconds).toBe(2)
  })

  it("getHealth('v3') 网络错误 → network_error", async () => {
    installRecorder(() => Promise.reject(new TypeError('fetch failed')))
    const err = (await getHealth('v3').catch((e: unknown) => e)) as ApiError
    expect(err.code).toBe('network_error')
    expect(err.httpStatus).toBe(0)
  })

  it("checkVersionGate：V3_WIRE_VERSION 对 accepted [2,2] → fail（v3 sidecar 已过并行期）", () => {
    const result = checkVersionGate(makeHealth([2, 2], 2), V3_WIRE_VERSION)
    expect(result.status).toBe('fail')
    expect(result.reason).toContain('高于')
  })

  it("probeEndpoints('v3')：5 路径均 ?v=3，零版本头；状态语义不变", async () => {
    const calls = installRecorder((url) => {
      const path = url.split('?')[0]
      if (path === '/slimapi/command')
        return jsonResponse({ code: 'thin_route_not_found' }, { status: 404 })
      if (path === '/slimapi/permissions')
        return jsonResponse({ code: 'transform_busy' }, { status: 503 })
      return jsonResponse({ items: [] })
    })
    const outcome = await probeEndpoints('v3')
    expect(calls).toHaveLength(5)
    expect(calls.every((c) => c.url.endsWith('?v=3'))).toBe(true)
    expect(calls.every((c) => headerOf(c, 'x-slimapi-version') === undefined)).toBe(true)
    expect(calls.every((c) => headerOf(c, 'x-client-name') === CLIENT_NAME)).toBe(true)
    expect(outcome.ok).toBe(false) // command 404 thin_route_not_found → fail
    const byPath = new Map(outcome.results.map((r) => [r.path, r]))
    expect(byPath.get('/slimapi/directories?v=3')?.status).toBe('ok')
    expect(byPath.get('/slimapi/permissions?v=3')?.status).toBe('warn')
    expect(byPath.get('/slimapi/command?v=3')?.status).toBe('fail')
    expect(byPath.get('/slimapi/command?v=3')?.errorCode).toBe('thin_route_not_found')
  })

  it("probeEndpoints('v3') 网络错误 → warn（不 fail-closed）", async () => {
    installRecorder(() => Promise.reject(new TypeError('down')))
    const outcome = await probeEndpoints('v3')
    expect(outcome.ok).toBe(true)
    expect(outcome.results.every((r) => r.status === 'warn')).toBe(true)
  })
})
