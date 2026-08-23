import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertV4Service } from './bootstrap'
import { EXPAND_CATEGORIES, READINESS_FEATURE_IDS } from './codecs'
import { ApiError } from './transport'

function versionsGolden(): Record<string, unknown> {
  return {
    current: 4,
    available: [4],
    capabilities: {
      '4': {
        globalSessions: true,
        auxiliaryFilters: true,
        sseReplay: true,
        qpImmediateFull: true,
        messagesSince: true,
        fileRaw: true,
        tokenFrameSeq: true,
        readiness: { ready: true, required: [...READINESS_FEATURE_IDS], satisfied: [...READINESS_FEATURE_IDS] },
        expand: { categories: [...EXPAND_CATEGORIES], fragmentMaxBytes: 65536 },
      },
    },
  }
}

describe('assertV4Service', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('accepts the current wire and capability contract with one request', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(versionsGolden())))
    vi.stubGlobal('fetch', fetchMock)
    await expect(assertV4Service()).resolves.toMatchObject({ wireVersion: 4 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/slimapi/versions?v=4')
  })

  it('rejects a non-v4 current wire', async () => {
    const payload = versionsGolden()
    payload['current'] = 3
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload))))
    await expect(assertV4Service()).rejects.toMatchObject({ kind: 'decode' } satisfies Partial<ApiError>)
  })

  it('rejects a missing required capability', async () => {
    const payload = versionsGolden()
    const capabilities = payload['capabilities'] as Record<string, Record<string, unknown>>
    capabilities['4']!['messagesSince'] = false
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload))))
    await expect(assertV4Service()).rejects.toMatchObject({ kind: 'decode' } satisfies Partial<ApiError>)
  })
})
