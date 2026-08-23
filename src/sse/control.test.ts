import { describe, expect, it } from 'vitest'
import type { SseEvent } from './parser'
import { decodeControlEvent } from './control'

const GLOBAL = { scope: 'global' } as const
const TOKEN = { scope: 'token', sessionID: 'ses-1' } as const

function frame(event: string, data: unknown, id?: string): SseEvent {
  return { event, data: JSON.stringify(data), ...(id === undefined ? {} : { id }) }
}

describe('decodeControlEvent', () => {
  it('normalizes all ten live q/p wire names into typed semantic variants', () => {
    const cases = [
      ['question.asked', { kind: 'question.asked' }],
      ['question.v2.asked', { kind: 'question.asked' }],
      ['question.replied', { kind: 'question.resolved', resolution: 'replied' }],
      ['question.v2.replied', { kind: 'question.resolved', resolution: 'replied' }],
      ['question.rejected', { kind: 'question.resolved', resolution: 'rejected' }],
      ['question.v2.rejected', { kind: 'question.resolved', resolution: 'rejected' }],
      ['permission.asked', { kind: 'permission.asked' }],
      ['permission.v2.asked', { kind: 'permission.asked' }],
      ['permission.replied', { kind: 'permission.resolved', resolution: 'replied' }],
      ['permission.v2.replied', { kind: 'permission.resolved', resolution: 'replied' }],
    ] as const

    for (const [eventType, normalized] of cases) {
      expect(decodeControlEvent(frame('message', {
        directory: '/repo', type: eventType, properties: { sessionID: 'ses-1' },
      }), GLOBAL)).toEqual({
        type: 'qp',
        eventType,
        ...normalized,
        directory: '/repo',
        properties: { sessionID: 'ses-1' },
      })
    }
  })

  it('normalizes v1 and v2 q/p wrappers to identical semantic shapes', () => {
    const decode = (eventType: string) => decodeControlEvent(frame('message', {
      directory: '/repo', type: eventType, properties: { sessionID: 'ses-1' },
    }), GLOBAL)
    const withoutWireType = (event: ReturnType<typeof decode>) => {
      if (event === null || event.type !== 'qp') return event
      const { eventType: _eventType, ...normalized } = event
      return normalized
    }

    expect(withoutWireType(decode('question.asked'))).toEqual(withoutWireType(decode('question.v2.asked')))
    expect(withoutWireType(decode('question.replied'))).toEqual(withoutWireType(decode('question.v2.replied')))
    expect(withoutWireType(decode('question.rejected'))).toEqual(withoutWireType(decode('question.v2.rejected')))
    expect(withoutWireType(decode('permission.asked'))).toEqual(withoutWireType(decode('permission.v2.asked')))
    expect(withoutWireType(decode('permission.replied'))).toEqual(withoutWireType(decode('permission.v2.replied')))
  })

  it('ignores unknown additive q/p wrapper types', () => {
    expect(decodeControlEvent(frame('message', {
      directory: '/repo', type: 'question.future', properties: {},
    }), GLOBAL)).toBeNull()
    expect(decodeControlEvent(frame('message', {
      directory: '/repo', type: 'permission.future', properties: {},
    }), GLOBAL)).toBeNull()
  })

  it('decodes digest changed/messagesRevision and structured lastError', () => {
    expect(decodeControlEvent(frame('session.digest', {
      sessionID: 'ses-1',
      directory: '/repo',
      changed: ['ses-1', 'ses-2'],
      messagesRevision: 12,
      lastError: {
        name: 'ProviderError', message: 'busy', at: 123, code: 'provider_model_overloaded',
        provider: 'p', model: 'm', retryAfter: 10, quotaResetAt: '2026-08-22T00:00:00Z',
      },
      turnIncarnation: 4,
      turn: 5,
    }), GLOBAL)).toEqual({
      type: 'session.digest',
      sessionID: 'ses-1',
      directory: '/repo',
      changed: ['ses-1', 'ses-2'],
      messagesRevision: 12,
      lastError: {
        name: 'ProviderError', message: 'busy', at: 123, code: 'provider_model_overloaded',
        provider: 'p', model: 'm', retryAfter: 10, quotaResetAt: '2026-08-22T00:00:00Z',
      },
      turnIncarnation: 4,
      turn: 5,
    })
    expect(decodeControlEvent(frame('session.digest', {
      sessionID: 'ses-1', directory: '/repo', lastError: null,
    }), GLOBAL)).toMatchObject({ lastError: null })
  })

  it('decodes independent session.error with its global event id and optional workspace directory', () => {
    expect(decodeControlEvent(frame('session.error', {
      directory: '/repo',
      name: 'SkillError',
      message: 'skill failed',
      at: 123,
      code: 'skill_parse_failed',
    }, 'g:aaaaaaaaaaaaaaaa:9'), GLOBAL)).toEqual({
      type: 'session.error',
      eventID: 'g:aaaaaaaaaaaaaaaa:9',
      directory: '/repo',
      name: 'SkillError',
      message: 'skill failed',
      at: 123,
      code: 'skill_parse_failed',
    })

    expect(decodeControlEvent(frame('session.error', {
      name: 'PluginError', message: 'plugin failed', at: 124, code: 'plugin_load_failed',
    }, 'g:aaaaaaaaaaaaaaaa:10'), GLOBAL)).not.toHaveProperty('directory')
    expect(() => decodeControlEvent(frame('session.error', {
      name: 'PluginError', message: 'plugin failed', at: 124, code: 'plugin_load_failed',
    }), GLOBAL)).toThrow('session.error SSE event id must be a non-empty string')
  })

  it('rejects structured error fields outside the frozen v4 bounds', () => {
    const digestWithError = (lastError: Record<string, unknown>): SseEvent => frame('session.digest', {
      sessionID: 'ses-1',
      directory: '/repo',
      lastError: {
        name: 'ProviderError', message: 'busy', at: 123, code: 'provider_rate_limited',
        ...lastError,
      },
    })

    expect(() => decodeControlEvent(digestWithError({ retryAfter: 86_401 }), GLOBAL))
      .toThrow('lastError.retryAfter must be an integer from 1 through 86400')
    expect(() => decodeControlEvent(digestWithError({ quotaResetAt: 'tomorrow' }), GLOBAL))
      .toThrow('lastError.quotaResetAt must be a finite number or ISO-8601 string')
    expect(() => decodeControlEvent(digestWithError({ provider: 'contains space' }), GLOBAL))
      .toThrow('lastError.provider violates the v4 provider/model constraints')
    expect(() => decodeControlEvent(frame('session.digest', {
      sessionID: 'ses-1', directory: '/repo', messagesRevision: -1,
    }), GLOBAL)).toThrow('messagesRevision must be a non-negative safe integer')
  })

  it('decodes all six requested token frame shapes', () => {
    const identity = { sessionID: 'ses-1', messageID: 'msg-1', partID: 'part-1' }
    const cases: Array<[SseEvent, unknown]> = [
      [frame('message.part.snapshot', { ...identity, text: 'anchor', done: false }),
        { type: 'token.snapshot.active', ...identity, text: 'anchor' }],
      [frame('message.part.delta', { ...identity, text: '+delta', seq: 2, partEventRevision: 7 }),
        { type: 'token.delta', ...identity, text: '+delta', seq: 2, partEventRevision: 7 }],
      [frame('message.part.snapshot', { ...identity, done: true }),
        { type: 'token.snapshot.done', ...identity }],
      [frame('message.part.snapshot', { ...identity, truncated: true, done: false }),
        { type: 'token.snapshot.truncated', ...identity, done: false }],
      [frame('resync', { reason: 'session_idle', sessionID: 'ses-1' }),
        { type: 'token.resync', reason: 'session_idle', sessionID: 'ses-1' }],
      [frame('server.heartbeat', {}), { type: 'heartbeat' }],
    ]
    for (const [input, expected] of cases) expect(decodeControlEvent(input, TOKEN)).toEqual(expected)
  })

  it('enforces terminal marker and token_memory_limit payload rules', () => {
    expect(() => decodeControlEvent(frame('message.part.snapshot', {
      sessionID: 's', messageID: 'm', partID: 'p', done: true, text: 'forbidden',
    }), { scope: 'token', sessionID: 's' })).toThrow('must not contain full text')
    expect(() => decodeControlEvent(frame('resync', {
      reason: 'token_memory_limit', sessionID: 's',
    }), { scope: 'token', sessionID: 's' })).toThrow('must carry seq')
    expect(() => decodeControlEvent(frame('message.part.snapshot', {
      sessionID: 's', messageID: 'm', partID: 'p', truncated: true, done: false, text: 'forbidden',
    }), { scope: 'token', sessionID: 's' })).toThrow('must not contain full text')
  })

  it('decodes current-v4 message.removed', () => {
    expect(decodeControlEvent(frame('message.removed', {
      sessionID: 's', messageID: 'm', seq: 3,
    }), { scope: 'token', sessionID: 's' })).toEqual({
      type: 'token.message.removed', sessionID: 's', messageID: 'm', seq: 3,
    })
  })

  it('rejects event families and session ids on the wrong stream', () => {
    expect(() => decodeControlEvent(frame('session.digest', {
      sessionID: 'ses-1', directory: '/repo',
    }), TOKEN)).toThrow('not valid on the token SSE stream')
    expect(() => decodeControlEvent(frame('message.part.delta', {
      sessionID: 'other', messageID: 'm', partID: 'p', text: '', seq: 1,
    }), TOKEN)).toThrow('does not match the token stream target')
    expect(() => decodeControlEvent(frame('server.connected', {
      sessionID: 'ses-1',
    }), TOKEN)).toThrow('unsupported v4 SSE event: server.connected')
  })
})
