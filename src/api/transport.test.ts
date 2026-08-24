import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clear } from './cache'
import { ApiError, request, type RequestSpec } from './transport'

function jsonSpec(overrides: Partial<RequestSpec<{ ok: boolean }>> = {}): RequestSpec<{ ok: boolean }> {
  return {
    path: '/slimapi/test',
    method: 'GET',
    retry: { kind: 'never' },
    cache: 'none',
    response: {
      kind: 'json',
      decode(value) {
        if (typeof value !== 'object' || value === null || Array.isArray(value) || (value as Record<string, unknown>)['ok'] !== true) {
          throw new TypeError('bad payload')
        }
        return { ok: true }
      },
    },
    ...overrides,
  }
}

describe('request transport', () => {
  beforeEach(() => clear())

  afterEach(() => {
    clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('injects v4, directory, client identity, and JSON headers', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ok: true })))
    vi.stubGlobal('fetch', fetchMock)

    await request(jsonSpec({ method: 'POST', directory: '/repo', query: [['limit', '20']], body: { x: 1 } }))

    const [url, init] = fetchMock.mock.calls[0]!
    const parsed = new URL(String(url), 'http://test')
    const headers = new Headers(init?.headers)
    expect(parsed.pathname).toBe('/slimapi/test')
    expect(parsed.searchParams.get('v')).toBe('4')
    expect(parsed.searchParams.get('directory')).toBe('/repo')
    expect(parsed.searchParams.get('limit')).toBe('20')
    expect(headers.get('X-Client-Name')).toBeTruthy()
    expect(headers.get('X-Client-Version')).toBeTruthy()
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(init?.body).toBe('{"x":1}')
  })

  it('maps network failures with endpoint context', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')))
    const error = await request(jsonSpec()).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).kind).toBe('network')
    expect((error as ApiError).endpoint.path).toBe('/slimapi/test')
  })

  it('retries an interrupted successful response body as a network failure', async () => {
    const interruptedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"ok":'))
        controller.error(new TypeError('body interrupted'))
      },
    })
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(interruptedBody, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(request(jsonSpec({
      retry: { kind: 'retry', maxAttempts: 2, retryNetwork: true, statuses: [] },
    }))).resolves.toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not retry a complete response containing malformed JSON', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"ok":', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const error = await request(jsonSpec({
      retry: { kind: 'retry', maxAttempts: 2, retryNetwork: true, statuses: [] },
    })).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).detail).toMatchObject({ kind: 'decode', issue: '成功响应不是合法 JSON' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('maps uncoded HTTP failures', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('down', { status: 503, statusText: 'Down' })))
    const error = await request(jsonSpec()).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).detail).toMatchObject({ kind: 'http', status: 503, body: 'down' })
  })

  it('preserves delta-seconds Retry-After on HTTP failures', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('down', {
      status: 503,
      headers: { 'Retry-After': '7' },
    })))

    const error = await request(jsonSpec()).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).detail).toMatchObject({ kind: 'http', retryAfterSeconds: 7 })
  })

  it('converts HTTP-date Retry-After to rounded-up relative seconds on envelopes', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-08-23T12:00:00.250Z'))
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ code: 'upstream_unavailable' }),
      {
        status: 503,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': 'Sun, 23 Aug 2026 12:00:02 GMT',
        },
      },
    )))

    const error = await request(jsonSpec()).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).detail).toMatchObject({ kind: 'envelope', retryAfterSeconds: 2 })
  })

  it('omits malformed Retry-After values', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('down', {
      status: 503,
      headers: { 'Retry-After': 'later' },
    })))

    const error = await request(jsonSpec()).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).detail).not.toHaveProperty('retryAfterSeconds')
  })

  it('maps coded error envelopes separately from HTTP failures', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ code: 'invalid_selector', message: 'bad v' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    )))
    const error = await request(jsonSpec()).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).detail).toMatchObject({ kind: 'envelope', status: 400, code: 'invalid_selector' })
  })

  it('maps decoder failures and retains endpoint context', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ok: false }))))
    const error = await request(jsonSpec()).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).detail).toMatchObject({ kind: 'decode', issue: 'decoder 抛出非 ApiError' })
    expect((error as ApiError).endpoint.url).toContain('v=4')
  })

  it('propagates abort errors without wrapping them', async () => {
    const controller = new AbortController()
    const abort = new DOMException('aborted', 'AbortError')
    controller.abort(abort)
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(abort))
    await expect(request(jsonSpec({ signal: controller.signal }))).rejects.toBe(abort)
  })

  it('aborts promptly during retry delay without starting another fetch', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const abort = new DOMException('cancelled during delay', 'AbortError')
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline'))
    vi.stubGlobal('fetch', fetchMock)

    const pending = request(jsonSpec({
      signal: controller.signal,
      retry: { kind: 'retry', maxAttempts: 2, retryNetwork: true, statuses: [], delayMs: 1_000 },
    }))
    let outcome: unknown = 'pending'
    void pending.then(
      (value) => { outcome = value },
      (error: unknown) => { outcome = error },
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    controller.abort(abort)
    await vi.advanceTimersByTimeAsync(0)

    try {
      expect(outcome).toBe(abort)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      await vi.runAllTimersAsync()
      await pending.catch(() => undefined)
    }
  })

  it('uses If-None-Match and returns the cached decoded body on 304', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { headers: { ETag: '"sample"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
    vi.stubGlobal('fetch', fetchMock)
    const decode = vi.fn(() => ({ ok: true }))
    const spec = jsonSpec({ cache: 'etag', response: { kind: 'json', decode } })

    await expect(request(spec)).resolves.toEqual({ ok: true })
    await expect(request(spec)).resolves.toEqual({ ok: true })

    expect(decode).toHaveBeenCalledTimes(1)
    expect(new Headers(fetchMock.mock.calls[1]![1]?.headers).get('If-None-Match')).toBe('"sample"')
  })
})
