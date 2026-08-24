import { effectScope } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  MessageSkeleton,
  MessagesResult,
  PendingResult,
  PermissionEntry,
  QuestionEntry,
  SessionLastError,
} from '../api/contracts'
import { ApiError } from '../api/transport'
import type { ControlEvent } from '../sse'
import {
  MessageSyncCoordinator,
  SessionMessageStore,
  SessionMessageStoreRegistry,
  WorkflowStore,
  buildBlocks,
  createDomainEventNormalizer,
  createMessageRecovery,
  normalizeAuthorityMessage,
  normalizePart,
  normalizeMessagesResult,
  workflowKey,
} from './index'

function message(
  id: string,
  text: string,
  options: { completed?: boolean; partID?: string; role?: 'user' | 'assistant' } = {},
): MessageSkeleton {
  const time: MessageSkeleton['info']['time'] = { created: 1 }
  if (options.completed === true) time.completed = 2
  return {
    info: {
      id,
      sessionID: 's1',
      role: options.role ?? 'assistant',
      time,
    },
    parts: [{
      id: options.partID ?? `p-${id}`,
      sessionID: 's1',
      messageID: id,
      type: 'text',
      text,
    }],
  }
}

function full(
  items: MessageSkeleton[],
  nextCursor: string | null = null,
  nextSince = 'since-1',
): MessagesResult {
  return { kind: 'full', items, nextCursor, nextSince }
}

function authority(
  result: MessagesResult,
  requestClock: number,
  policy: 'replace' | 'merge-latest' | 'prepend' | 'resync' = 'replace',
) {
  return normalizeMessagesResult(result, {
    directory: '/work',
    sessionID: 's1',
    operation: 'refresh',
    requestClock,
    policy,
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('message reducer and single live/settled model', () => {
  const sessionError: SessionLastError = {
    name: 'ProviderError',
    message: 'quota exhausted',
    at: 1,
    code: 'provider_quota_exceeded',
  }

  it('stores digest lastError in the matching session snapshot', () => {
    const current = new SessionMessageStore('/work', 's1')
    const other = new SessionMessageStore('/work', 's2')

    current.dispatch({
      type: 'session.digest', directory: '/work', sessionID: 's1',
      messagesRevision: null, lastError: sessionError,
    })

    expect(current.snapshot.value.lastError).toEqual(sessionError)
    expect(other.snapshot.value.lastError).toBeNull()
  })

  it('clears only the matching session snapshot when digest lastError is null', () => {
    const current = new SessionMessageStore('/work', 's1')
    const other = new SessionMessageStore('/work', 's2')
    current.dispatch({ type: 'session.digest', directory: '/work', sessionID: 's1', messagesRevision: null, lastError: sessionError })
    other.dispatch({ type: 'session.digest', directory: '/work', sessionID: 's2', messagesRevision: null, lastError: { ...sessionError, message: 'other' } })

    current.dispatch({ type: 'session.digest', directory: '/work', sessionID: 's1', messagesRevision: null, lastError: null })

    expect(current.snapshot.value.lastError).toBeNull()
    expect(other.snapshot.value.lastError?.message).toBe('other')
  })

  it('clears the session error when a deleted digest arrives', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch({ type: 'session.digest', directory: '/work', sessionID: 's1', messagesRevision: null, lastError: sessionError })

    store.dispatch({
      type: 'session.digest', directory: '/work', sessionID: 's1',
      messagesRevision: null, deleted: true, lastError: { ...sessionError, message: 'ignored' },
    })

    expect(store.snapshot.value.lastError).toBeNull()
  })

  it('deduplicates pagination overlap while preserving old-to-new order', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m2', 'two'), message('m3', 'three')], 'c1'), 0))
    store.dispatch(authority(full([message('m1', 'one'), message('m2', 'two')]), store.clock, 'prepend'))

    expect(store.snapshot.value.order).toEqual(['m1', 'm2', 'm3'])
  })

  it('keeps a removal tombstone from being resurrected by an older authority response', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m1', 'old')]), 0))
    const staleRequestClock = store.clock
    store.dispatch({
      type: 'message.removed',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      source: 'sse',
    })
    store.dispatch(authority(full([message('m1', 'stale response')]), staleRequestClock))

    expect(store.snapshot.value.order).toEqual([])
    expect(store.snapshot.value.tombstones['m1']).toBeDefined()
  })

  it('rejects late deltas after a tombstone', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch({
      type: 'message.removed',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      source: 'sse',
    })
    store.dispatch({
      type: 'stream.delta',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'p1',
      text: 'late',
      partEventRevision: 1,
    })

    expect(store.snapshot.value.entities['m1']).toBeUndefined()
    expect(store.snapshot.value.generation).toBeNull()
  })

  it('applies partEventRevision only when it is strictly greater', () => {
    const store = new SessionMessageStore('/work', 's1')
    const delta = (text: string, partEventRevision: number) => store.dispatch({
      type: 'stream.delta' as const,
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'p1',
      text,
      partEventRevision,
    })
    delta('A', 2)
    delta('old', 1)
    delta('same', 2)
    delta('B', 3)

    expect(store.snapshot.value.entities['m1']?.parts['p1']?.text).toBe('AB')
  })

  it('fences events from another directory or session', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch({
      type: 'stream.delta',
      directory: '/other',
      sessionID: 's1',
      messageID: 'bad-dir',
      partID: 'p1',
      text: 'x',
      partEventRevision: 1,
    })
    store.dispatch({
      type: 'stream.delta',
      directory: '/work',
      sessionID: 's2',
      messageID: 'bad-session',
      partID: 'p1',
      text: 'x',
      partEventRevision: 1,
    })

    expect(store.snapshot.value.order).toEqual([])
  })

  it('rejects a full-message authority payload for another session', () => {
    const store = new SessionMessageStore('/work', 's1')
    const foreign = message('m1', 'foreign')
    foreign.info = { ...foreign.info, sessionID: 's2' }
    const event = normalizeAuthorityMessage(foreign, {
      directory: '/work', sessionID: 's1', requestClock: 0,
    })

    expect(store.dispatch(event)).toBe(false)
    expect(store.snapshot.value.order).toEqual([])
  })

  it('hands stream ownership to terminal REST and rejects a late stream delta', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch({
      type: 'stream.delta',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'p1',
      text: 'draft',
      partEventRevision: 4,
    })
    store.dispatch(authority(full([message('m1', 'final', { completed: true, partID: 'p1' })]), store.clock))
    store.dispatch({
      type: 'stream.delta',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'p1',
      text: 'late',
      partEventRevision: 5,
    })

    const part = store.snapshot.value.entities['m1']?.parts['p1']
    expect(part?.text).toBe('final')
    expect(part?.ownership).toBe('rest')
    expect(store.snapshot.value.generation).toBeNull()
  })

  it('preserves stream-owned text when a non-terminal REST skeleton arrives', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch({
      type: 'stream.delta',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'p1',
      text: 'live',
      partEventRevision: 1,
    })
    store.dispatch(authority(full([message('m1', 'older REST', { partID: 'p1' })]), store.clock))

    expect(store.snapshot.value.entities['m1']?.parts['p1']?.text).toBe('live')
    expect(store.snapshot.value.entities['m1']?.parts['p1']?.ownership).toBe('stream')
  })

  it('lets streaming continue when the non-terminal REST skeleton arrives first', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m1', 'older', { partID: 'p1' })]), 0))
    store.dispatch({
      type: 'stream.delta',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'p1',
      text: ' tail',
      partEventRevision: 1,
    })

    expect(store.snapshot.value.entities['m1']?.parts['p1']?.text).toBe('older tail')
    expect(store.snapshot.value.entities['m1']?.parts['p1']?.ownership).toBe('stream')
  })

  it('rejects late stream parts omitted by a terminal REST message', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch({
      type: 'stream.delta',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'draft',
      text: 'draft',
      partEventRevision: 1,
    })
    store.dispatch(authority(full([message('m1', 'final', { completed: true, partID: 'final' })]), store.clock))
    store.dispatch({
      type: 'stream.delta',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'draft',
      text: 'late',
      partEventRevision: 2,
    })

    expect(store.snapshot.value.entities['m1']?.partOrder).toEqual(['final'])
    expect(store.snapshot.value.entities['m1']?.parts['draft']).toBeUndefined()
  })

  it('does not let an active stream snapshot clear REST-owned final text', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m1', 'final', { completed: true, partID: 'p1' })]), 0))
    store.dispatch({
      type: 'stream.snapshot',
      directory: '/work',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'p1',
      phase: 'active',
      text: 'stale snapshot',
    })

    expect(store.snapshot.value.entities['m1']?.parts['p1']?.text).toBe('final')
  })

  it('preserves the loaded page budget across deltas and latest-page merges', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m2', 'two')], 'c1'), 0))
    store.dispatch(authority(full([message('m1', 'one')]), store.clock, 'prepend'))
    expect(store.snapshot.value.loadedPages).toBe(2)

    store.dispatch(authority({ kind: 'delta', items: [message('m3', 'three')], removed: [], nextSince: 's2' }, store.clock, 'merge-latest'))
    store.dispatch(authority(full([message('m4', 'four')]), store.clock, 'merge-latest'))

    expect(store.snapshot.value.loadedPages).toBe(2)
  })

  it('marks a delta without a continuation token for authoritative resync', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority({ kind: 'delta', items: [], removed: [] }, 0, 'merge-latest'))

    expect(store.snapshot.value.needsResync).toBe(true)
  })

  it('treats reset and full responses to a delta intent as authoritative rebuilds', () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('stale', 'old')]), 0))
    store.dispatch(normalizeMessagesResult({
      kind: 'reset',
      items: [message('fresh', 'new')],
      nextCursor: null,
      nextSince: 'since-reset',
    }, {
      directory: '/work', sessionID: 's1', operation: 'delta', requestClock: store.clock,
      policy: 'merge-latest',
    }))
    expect(store.snapshot.value.order).toEqual(['fresh'])

    store.dispatch(normalizeMessagesResult(full([message('newest', 'newest')]), {
      directory: '/work', sessionID: 's1', operation: 'delta', requestClock: store.clock,
      policy: 'merge-latest',
    }))
    expect(store.snapshot.value.order).toEqual(['newest'])
  })
})

describe('normalizer', () => {
  it('deduplicates replayed token seq before producing a DomainEvent', () => {
    const normalizer = createDomainEventNormalizer()
    const event: ControlEvent = {
      type: 'token.delta',
      sessionID: 's1',
      messageID: 'm1',
      partID: 'p1',
      text: 'x',
      seq: 8,
      partEventRevision: 2,
    }

    expect(normalizer.normalizeSse(event, '/work')?.type).toBe('stream.delta')
    expect(normalizer.normalizeSse(event, '/work')).toBeNull()
  })

  it('keeps replay sequence ledgers isolated by directory and session', () => {
    const normalizer = createDomainEventNormalizer()
    const event: ControlEvent = {
      type: 'token.delta',
      sessionID: 'same',
      messageID: 'm1',
      partID: 'p1',
      text: 'x',
      seq: 8,
    }

    expect(normalizer.normalizeSse(event, '/a')?.type).toBe('stream.delta')
    expect(normalizer.normalizeSse(event, '/b')?.type).toBe('stream.delta')
  })

  it('normalizes every control family without leaking wire-shape narrowing downstream', () => {
    const normalizer = createDomainEventNormalizer()
    const cases: ControlEvent[] = [
      { type: 'heartbeat' },
      { type: 'resync', reason: 'epoch_changed' },
      {
        type: 'session.digest',
        sessionID: 's1',
        directory: '/work',
        messagesRevision: 4,
      },
      {
        type: 'qp',
        kind: 'question.resolved',
        eventType: 'question.replied',
        resolution: 'replied',
        directory: '/work',
        properties: { id: 'q1', sessionID: 's1' },
      },
    ]

    expect(cases.map((event) => normalizer.normalizeSse(event, '/work')?.type)).toEqual([
      'transport.heartbeat',
      'session.resync',
      'session.digest',
      'workflow.resolved',
    ])
  })

  it('records session digest revision on the matching session snapshot', () => {
    const store = new SessionMessageStore('/work', 's1')
    const normalizer = createDomainEventNormalizer()
    const event = normalizer.normalizeSse({
      type: 'session.digest',
      sessionID: 's1',
      directory: '/work',
      messagesRevision: 9,
    }, '/work')
    if (event === null) throw new Error('digest unexpectedly dropped')

    store.dispatch(event)

    expect(store.snapshot.value.messagesRevision).toBe(9)
  })

  it('preserves the complete transport meta contract', () => {
    const normalizer = createDomainEventNormalizer()

    expect(normalizer.normalizeSse({
      type: 'meta',
      meta: {
        subscriberId: 'subscriber-1',
        tokens: true,
        capabilities: { sseReplay: true, tokenFrameSeq: true },
        epoch: 'epoch-1',
        seqBase: 17,
      },
    }, '/work')).toEqual({
      type: 'transport.meta',
      subscriberID: 'subscriber-1',
      tokens: true,
      capabilities: { sseReplay: true, tokenFrameSeq: true },
      epoch: 'epoch-1',
      seqBase: 17,
    })
  })

  it('resets token replay admission when the transport epoch changes', () => {
    const normalizer = createDomainEventNormalizer()
    const meta = (epoch: string): ControlEvent => ({
      type: 'meta',
      meta: { subscriberId: 'sub', tokens: true, capabilities: { sseReplay: true }, epoch, seqBase: 0 },
    })
    const delta = (seq: number): ControlEvent => ({
      type: 'token.delta', sessionID: 's1', messageID: 'm1', partID: 'p1', text: 'x', seq,
    })

    normalizer.normalizeSse(meta('epoch-1'), '/work')
    expect(normalizer.normalizeSse(delta(8), '/work')?.type).toBe('stream.delta')
    expect(normalizer.normalizeSse(delta(8), '/work')).toBeNull()
    normalizer.normalizeSse(meta('epoch-2'), '/work')

    expect(normalizer.normalizeSse(delta(1), '/work')?.type).toBe('stream.delta')
  })

  it('represents an absent digest revision as unknown instead of revision zero', () => {
    const normalizer = createDomainEventNormalizer()

    expect(normalizer.normalizeSse({
      type: 'session.digest', sessionID: 's1', directory: '/work',
    }, '/work')).toMatchObject({ type: 'session.digest', messagesRevision: null })
  })
})

describe('SessionMessageStore lifecycle and compound identity', () => {
  it('reuses only an exact directory+sessionID key and replaces the shallow snapshot', () => {
    const scope = effectScope()
    scope.run(() => {
      const registry = new SessionMessageStoreRegistry()
      const a = registry.get('/a', 's1')
      const same = registry.get('/a', 's1')
      const otherDirectory = registry.get('/b', 's1')
      const before = a.snapshot.value
      a.dispatch(normalizeMessagesResult(full([message('m1', 'x')]), {
        directory: '/a',
        sessionID: 's1',
        operation: 'refresh',
        requestClock: 0,
        policy: 'replace',
      }))

      expect(a).toBe(same)
      expect(a).not.toBe(otherDirectory)
      expect(a.snapshot.value).not.toBe(before)
      registry.dispose()
    })
    scope.stop()
  })

  it('does not replace the shallow snapshot for a fenced foreign event', () => {
    const store = new SessionMessageStore('/a', 's1')
    const before = store.snapshot.value

    expect(store.dispatch(authority(full([message('m1', 'x')]), 0))).toBe(false)
    expect(store.snapshot.value).toBe(before)
  })
})

describe('MessageSyncCoordinator', () => {
  it('keeps AbortController ownership isolated per operation', async () => {
    const signals: AbortSignal[] = []
    const pending: Array<(value: MessagesResult) => void> = []
    const read = vi.fn((_sid: string, _query: object, options: { signal?: AbortSignal }) => {
      if (options.signal !== undefined) signals.push(options.signal)
      return new Promise<MessagesResult>((resolve) => pending.push(resolve))
    })
    const store = new SessionMessageStore('/work', 's1')
    const sync = new MessageSyncCoordinator(store, { read })

    const refresh1 = sync.readAuthorityPage({ operation: 'refresh', query: { limit: 50 } })
    const page = sync.readAuthorityPage({ operation: 'page', query: { before: 'c1', limit: 50 } })
    const refresh2 = sync.readAuthorityPage({ operation: 'refresh', query: { limit: 50 } })

    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
    expect(signals[2]?.aborted).toBe(false)
    pending[1]?.(full([]))
    pending[2]?.(full([]))
    await Promise.all([page, refresh2])
    await expect(refresh1).rejects.toMatchObject({ name: 'AbortError' })
    sync.dispose()
  })

  it('does not turn an intentionally superseded read into a trailing retry', async () => {
    vi.useFakeTimers()
    let calls = 0
    const sync = new MessageSyncCoordinator(new SessionMessageStore('/work', 's1'), {
      trailingMs: 10,
      read: async (_sessionID, _query, { signal }) => {
        calls += 1
        if (calls === 1) {
          return await new Promise<MessagesResult>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          })
        }
        return full([message(`m${calls}`, 'ok')])
      },
    })

    const superseded = sync.sync({ operation: 'refresh' }, 'replace')
    const winner = sync.sync({ operation: 'refresh' }, 'replace')
    await Promise.all([superseded, winner])
    await vi.advanceTimersByTimeAsync(20)

    expect(calls).toBe(2)
    sync.dispose()
  })

  it('honors Retry-After circuit and trailing-merges automatic refreshes', async () => {
    vi.useFakeTimers()
    const busy = Object.assign(new Error('busy'), { status: 503, retryAfterSeconds: 3 })
    const read = vi.fn()
      .mockRejectedValueOnce(busy)
      .mockResolvedValue(full([message('m1', 'ok')]))
    const store = new SessionMessageStore('/work', 's1')
    const sync = new MessageSyncCoordinator(store, { read, trailingMs: 100 })

    await expect(sync.sync({ operation: 'refresh', query: { limit: 50 } }, 'merge-latest'))
      .resolves.toMatchObject({ status: 'failed' })
    sync.schedule({ operation: 'refresh', query: { limit: 50 } }, 'merge-latest')
    sync.schedule({ operation: 'refresh', query: { limit: 50 } }, 'merge-latest')
    await vi.advanceTimersByTimeAsync(2_999)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(101)
    expect(read).toHaveBeenCalledTimes(2)
    expect(store.snapshot.value.order).toEqual(['m1'])
    sync.dispose()
  })

  it('uses ApiError Retry-After instead of the default 30-second 503 circuit', async () => {
    const read = vi.fn().mockRejectedValue(new ApiError({
      kind: 'http',
      endpoint: { method: 'GET', path: '/slimapi/session/s1/messages', url: '/slimapi/session/s1/messages?v=4' },
      status: 503,
      statusText: 'Service Unavailable',
      retryAfterSeconds: 7,
    }))
    const sync = new MessageSyncCoordinator(new SessionMessageStore('/work', 's1'), {
      read,
      now: () => 1_000,
    })

    await expect(sync.readAuthorityPage({ operation: 'refresh' })).rejects.toBeInstanceOf(ApiError)

    expect(sync.retryAt).toBe(8_000)
    sync.dispose()
  })

  it('reschedules trailing work when another operation extends the open circuit', async () => {
    vi.useFakeTimers()
    let calls = 0
    const rejectors: Array<(error: unknown) => void> = []
    const read = vi.fn(() => {
      calls += 1
      if (calls <= 2) {
        return new Promise<MessagesResult>((_resolve, reject) => rejectors.push(reject))
      }
      return Promise.resolve(full([message(`m${calls}`, 'ok')]))
    })
    const sync = new MessageSyncCoordinator(new SessionMessageStore('/work', 's1'), { read })

    const refresh = sync.sync({ operation: 'refresh' })
    const page = sync.sync({ operation: 'page', query: { before: 'cursor' } })
    rejectors[0]?.(Object.assign(new Error('short outage'), { status: 503, retryAfterSeconds: 0.01 }))
    await refresh
    rejectors[1]?.(Object.assign(new Error('long outage'), { status: 503, retryAfterSeconds: 0.05 }))
    await page
    await vi.advanceTimersByTimeAsync(20)
    expect(calls).toBe(2)

    await vi.advanceTimersByTimeAsync(40)
    expect(calls).toBe(4)
    sync.dispose()
  })

  it('uses the full-message authority lane for terminal ownership handoff', async () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch({
      type: 'stream.delta', directory: '/work', sessionID: 's1', messageID: 'm1', partID: 'p1',
      text: 'draft', partEventRevision: 1,
    })
    const readFull = vi.fn().mockResolvedValue(message('m1', 'final', { completed: true, partID: 'p1' }))
    const sync = new MessageSyncCoordinator(store, { readFull })

    await sync.syncAuthorityMessage('m1')

    expect(readFull).toHaveBeenCalledWith('s1', 'm1', expect.objectContaining({ directory: '/work' }))
    expect(store.snapshot.value.entities['m1']?.parts['p1']?.text).toBe('final')
    expect(store.snapshot.value.generation).toBeNull()
    sync.dispose()
  })

  it('trailing-retries a failed full-message authority handoff', async () => {
    vi.useFakeTimers()
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch({
      type: 'stream.delta', directory: '/work', sessionID: 's1', messageID: 'm1', partID: 'p1',
      text: 'draft', partEventRevision: 1,
    })
    let calls = 0
    const sync = new MessageSyncCoordinator(store, {
      trailingMs: 1,
      readFull: async () => {
        calls += 1
        if (calls === 1) {
          throw Object.assign(new Error('unavailable'), { status: 503, retryAfterSeconds: 0.01 })
        }
        return message('m1', 'final', { completed: true, partID: 'p1' })
      },
    })

    expect((await sync.syncAuthorityMessage('m1')).status).toBe('failed')
    await vi.advanceTimersByTimeAsync(20)

    expect(calls).toBe(2)
    expect(store.snapshot.value.entities['m1']?.parts['p1']?.text).toBe('final')
    sync.dispose()
  })

  it('delta 操作自动携带 snapshot.nextSince 做增量拉取并采纳新 token', async () => {
    const read = vi.fn().mockResolvedValue({ kind: 'delta', items: [message('m2', 'two')], removed: ['m1'], nextSince: 'since-2' } as MessagesResult)
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m1', 'one')]), 0))
    const sync = new MessageSyncCoordinator(store, { read })

    const read1 = await sync.readAuthorityPage({ operation: 'delta' })
    expect(read).toHaveBeenCalledWith('s1', { since: 'since-1' }, expect.objectContaining({ directory: '/work' }))
    expect(read1.result).toMatchObject({ kind: 'delta', removed: ['m1'] })

    sync.commitAuthoritySnapshot(read1)
    expect(store.snapshot.value.nextSince).toBe('since-2')
    expect(store.snapshot.value.order).toEqual(['m2'])
    sync.dispose()
  })

  it('无 nextSince token 时 delta 退化为全量请求且响应按全量替换处理', async () => {
    const read = vi.fn().mockResolvedValue(full([message('m1', 'one')]))
    const store = new SessionMessageStore('/work', 's1')
    // seed 不带 token（无 nextSince 字段），模拟首次打开的会话
    store.dispatch(authority({ kind: 'full', items: [message('m0', 'settled old')], nextCursor: null }, 0))
    const sync = new MessageSyncCoordinator(store, { read })

    const read1 = await sync.readAuthorityPage({ operation: 'delta' })
    expect(read).toHaveBeenCalledWith('s1', {}, expect.anything())

    sync.commitAuthoritySnapshot(read1)
    // operation=delta + full 形状 → reducer 强制 resync 策略：全量替换，未在响应中的旧消息被清除
    expect(store.snapshot.value.order).toEqual(['m1'])
    expect(store.snapshot.value.entities['m0']).toBeUndefined()
    sync.dispose()
  })

  it('since 请求返回 reset 形状（无 removed、携带新 nextSince）时全量替换本地视图', async () => {
    const read = vi.fn().mockResolvedValue({ kind: 'reset', items: [message('m2', 'fresh')], nextCursor: null, nextSince: 'since-9' } as MessagesResult)
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m1', 'old')]), 0))
    const sync = new MessageSyncCoordinator(store, { read })

    const read1 = await sync.readAuthorityPage({ operation: 'delta' })
    expect(read1.result).toMatchObject({ kind: 'reset' })
    sync.commitAuthoritySnapshot(read1)

    expect(store.snapshot.value.order).toEqual(['m2'])
    expect(store.snapshot.value.entities['m1']).toBeUndefined()
    expect(store.snapshot.value.nextSince).toBe('since-9')
    sync.dispose()
  })

  it('delta 响应缺 nextSince（CAS 竞争）时丢弃 token 并标记 needsResync', async () => {
    const read = vi.fn().mockResolvedValue({ kind: 'delta', items: [], removed: [] } as MessagesResult)
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m1', 'one')]), 0))
    const sync = new MessageSyncCoordinator(store, { read })

    const read1 = await sync.readAuthorityPage({ operation: 'delta' })
    sync.commitAuthoritySnapshot(read1)

    expect(store.snapshot.value.nextSince).toBeNull()
    expect(store.snapshot.value.needsResync).toBe(true)
    sync.dispose()
  })

  it('since token 遭 400 时告警、丢弃 token 并当次降级为全量拉取', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const read = vi.fn()
        .mockRejectedValueOnce(new ApiError({
          kind: 'http',
          endpoint: { method: 'GET', path: '/slimapi/session/s1/messages', url: '/slimapi/session/s1/messages?v=4' },
          status: 400,
          statusText: 'Bad Request',
        }))
        .mockResolvedValueOnce(full([message('m1', 'ok')], null, 'since-2'))
        .mockResolvedValueOnce(full([message('m1', 'ok')], null, 'since-3'))
      const store = new SessionMessageStore('/work', 's1')
      store.dispatch(authority(full([message('m0', 'seed')]), 0))
      const sync = new MessageSyncCoordinator(store, { read })

      const read1 = await sync.readAuthorityPage({ operation: 'delta' })
      expect(read).toHaveBeenCalledTimes(2)
      expect(read).toHaveBeenNthCalledWith(1, 's1', { since: 'since-1' }, expect.anything())
      expect(read).toHaveBeenNthCalledWith(2, 's1', {}, expect.anything())
      expect(read1.result).toMatchObject({ kind: 'full' })
      expect(warn).toHaveBeenCalledTimes(1)

      // token 已丢弃：即使 snapshot 尚未 commit 新值也不再用旧 token 重试差分
      await sync.readAuthorityPage({ operation: 'delta' })
      expect(read).toHaveBeenNthCalledWith(3, 's1', {}, expect.anything())
      sync.dispose()
    } finally {
      warn.mockRestore()
    }
  })

  it('带 before 的翻页 intent 不注入 since（两轴互斥）', async () => {
    const read = vi.fn().mockResolvedValue(full([message('m1', 'one')]))
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m0', 'seed')]), 0))
    const sync = new MessageSyncCoordinator(store, { read })

    await sync.readAuthorityPage({ operation: 'page', query: { before: 'cursor-1' } })
    expect(read).toHaveBeenCalledWith('s1', { before: 'cursor-1' }, expect.anything())
    sync.dispose()
  })
})

describe('message recovery', () => {
  it('rebuilds from the newest page and boundedly drains until the old anchor is covered', async () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('old-new', 'old-new')]), 0))
    store.dispatch(normalizeMessagesResult(full([message('old-anchor', 'old')]), {
      directory: '/work', sessionID: 's1', operation: 'page', requestClock: store.clock,
      policy: 'prepend',
    }))
    const read = vi.fn()
      .mockResolvedValueOnce(full([message('new-2', 'new2'), message('new-3', 'new3')], 'c1', 's2'))
      .mockResolvedValueOnce(full([message('old-anchor', 'fresh old'), message('new-1', 'new1')], null, 's2'))
    const sync = new MessageSyncCoordinator(store, { read })
    const recovery = createMessageRecovery(store, sync)

    await recovery.resync()

    expect(read).toHaveBeenCalledTimes(2)
    expect(store.snapshot.value.order).toEqual(['old-anchor', 'new-1', 'new-2', 'new-3'])
    expect(store.snapshot.value.entities['old-new']).toBeUndefined()
    sync.dispose()
  })

  it('uses the previous loaded-page count as the exact recovery drain budget', async () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('old-anchor', 'old')]), 0))
    const read = vi.fn().mockResolvedValue(full([message('new-1', 'new')], 'c1'))
    const sync = new MessageSyncCoordinator(store, { read })

    const result = await createMessageRecovery(store, sync).resync()

    expect(read).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ restoredAnchor: false, pagesRead: 1, stoppedBy: 'page-budget' })
    sync.dispose()
  })

  it('retains the original anchor and page budget when a failed recovery is retried', async () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('old-new', 'old-new')]), 0))
    store.dispatch(normalizeMessagesResult(full([message('old-anchor', 'old')]), {
      directory: '/work', sessionID: 's1', operation: 'page', requestClock: store.clock,
      policy: 'prepend',
    }))
    const read = vi.fn()
      .mockResolvedValueOnce(full([message('new-2', 'new2')], 'c1'))
      .mockRejectedValueOnce(new Error('older page failed'))
      .mockResolvedValueOnce(full([message('new-2', 'new2')], 'c1'))
      .mockResolvedValueOnce(full([message('old-anchor', 'fresh old')], null))
    const sync = new MessageSyncCoordinator(store, { read })
    const recovery = createMessageRecovery(store, sync)

    await expect(recovery.resync()).rejects.toThrow('older page failed')
    await expect(recovery.resync()).resolves.toMatchObject({ restoredAnchor: true, pagesRead: 2 })

    expect(read).toHaveBeenCalledTimes(4)
    expect(store.snapshot.value.order).toEqual(['old-anchor', 'new-2'])
    sync.dispose()
  })

  it('revalidates retained expanded messages and reports dropped expanded identities', async () => {
    const store = new SessionMessageStore('/work', 's1')
    store.dispatch(authority(full([message('m1', 'skeleton')]), 0))
    const read = vi.fn().mockResolvedValue(full([message('m1', 'fresh skeleton')]))
    const readFull = vi.fn().mockResolvedValue(message('m1', 'full body', { completed: true }))
    const sync = new MessageSyncCoordinator(store, { read, readFull })

    const result = await createMessageRecovery(store, sync).resync({
      revalidateMessageIDs: ['m1', 'deleted'],
    })

    expect(readFull).toHaveBeenCalledTimes(1)
    expect(store.snapshot.value.entities['m1']?.parts['p-m1']?.text).toBe('full body')
    expect(result.revalidatedMessageIDs).toEqual(['m1'])
    expect(result.droppedMessageIDs).toEqual(['deleted'])
    sync.dispose()
  })

  it('does not backfill older pages when there was no previous anchor', async () => {
    const store = new SessionMessageStore('/work', 's1')
    const read = vi.fn().mockResolvedValue(full([message('new-1', 'new')], 'c1'))
    const sync = new MessageSyncCoordinator(store, { read })

    const result = await createMessageRecovery(store, sync).resync()

    expect(read).toHaveBeenCalledTimes(1)
    expect(result.restoredAnchor).toBe(true)
    sync.dispose()
  })
})

function question(id: string, directory = '/work'): QuestionEntry {
  return {
    id,
    sessionID: 's1',
    directory,
    questions: [{ question: 'Continue?', options: [] }],
  }
}

function emptyPermissions(): PendingResult<PermissionEntry> {
  return {
    items: [],
    errors: [],
    authoritativeDirectories: null,
    discoveryComplete: true,
  }
}

describe('WorkflowStore', () => {
  it('reconciles an asked-only replay to the authoritative pending session set', async () => {
    const current = { ...question('current'), sessionID: 'current-session' }
    const store = new WorkflowStore({
      getQuestions: async () => ({
        items: [current],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      }),
      getPermissions: async () => emptyPermissions(),
      replyQuestion: async () => undefined,
      rejectQuestion: async () => undefined,
      replyPermission: async () => undefined,
    })
    store.applyEvent({
      type: 'workflow.asked',
      kind: 'question',
      directory: '/work',
      entry: { ...question('stale'), sessionID: 'stale-session' },
    })
    const pendingSessionIDs = (): string[] => store.snapshot.value.visibleKeys
      .map((key) => store.snapshot.value.requests[key]?.sessionID)
      .filter((id): id is string => typeof id === 'string')

    expect(pendingSessionIDs()).toEqual(['stale-session'])
    await store.refresh()

    expect(pendingSessionIDs()).toEqual(['current-session'])
    expect(store.snapshot.value.requests[workflowKey('question', '/work', 'stale')]).toBeUndefined()
    expect(store.snapshot.value.requests[workflowKey('question', '/work', 'current')]?.sessionID)
      .toBe('current-session')
    store.dispose()
  })

  it('keeps a terminal question resolution when its retired HTTP write rejects late', async () => {
    let failWrite!: (reason?: unknown) => void
    const reply = new Promise<void>((_resolve, reject) => { failWrite = reject })
    const store = new WorkflowStore({
      getQuestions: async () => ({
        items: [question('q1')],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      }),
      getPermissions: async () => emptyPermissions(),
      replyQuestion: async () => reply,
      rejectQuestion: async () => undefined,
      replyPermission: async () => undefined,
    })
    store.adoptQuestions({
      items: [question('q1')],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    const key = workflowKey('question', '/work', 'q1')

    const write = store.replyQuestion('/work', 'q1', [['yes']]).then(
      () => null,
      (error: unknown) => error,
    )
    expect(store.snapshot.value.requests[key]?.status).toBe('resolving')

    expect(store.applyEvent({
      type: 'workflow.resolved',
      kind: 'question',
      directory: '/work',
      id: 'q1',
      sessionID: 's1',
      resolution: 'replied',
    })).toBe(true)
    expect(store.snapshot.value.requests[key]?.status).toBe('resolved')
    expect(store.snapshot.value.visibleKeys).not.toContain(key)

    const failure = new Error('late HTTP failure')
    failWrite(failure)
    expect(await write).toBe(failure)
    expect(store.snapshot.value.requests[key]?.status).toBe('resolved')
    expect(store.snapshot.value.requests[key]?.error).toBeNull()
    expect(store.snapshot.value.visibleKeys).not.toContain(key)
    store.dispose()
  })

  it('does not let an in-flight old asked authority response revive an optimistic resolution', async () => {
    let release!: (value: PendingResult<QuestionEntry>) => void
    const questions = new Promise<PendingResult<QuestionEntry>>((resolve) => { release = resolve })
    const store = new WorkflowStore({
      getQuestions: () => questions,
      getPermissions: async () => emptyPermissions(),
      replyQuestion: async () => undefined,
      rejectQuestion: async () => undefined,
      replyPermission: async () => undefined,
    })
    const normalizer = createDomainEventNormalizer()
    const asked = normalizer.normalizeSse({
      type: 'qp',
      kind: 'question.asked',
      eventType: 'question.asked',
      directory: '/work',
      properties: {
        id: 'q1',
        sessionID: 's1',
        questions: [{ question: 'Continue?', options: [] }],
      },
    }, '/work')
    if (asked === null) throw new Error('asked event unexpectedly deduplicated')
    store.applyEvent(asked)
    const refresh = store.refresh()
    await store.replyQuestion('/work', 'q1', [['yes']])
    release({
      items: [question('q1')],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    await refresh

    const key = workflowKey('question', '/work', 'q1')
    expect(store.snapshot.value.requests[key]?.status).toBe('resolved')
    expect(store.snapshot.value.visibleKeys).not.toContain(key)
    store.dispose()
  })

  it('applies partial authority only to declared directories', async () => {
    const store = new WorkflowStore({
      getQuestions: async () => ({
        items: [question('a', '/a')],
        errors: [],
        authoritativeDirectories: ['/a'],
        discoveryComplete: true,
      }),
      getPermissions: async () => emptyPermissions(),
      replyQuestion: async () => undefined,
      rejectQuestion: async () => undefined,
      replyPermission: async () => undefined,
    })
    store.adoptQuestions({
      items: [question('b', '/b')],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    await store.refresh()

    expect(store.snapshot.value.visibleKeys).toEqual([
      workflowKey('question', '/b', 'b'),
      workflowKey('question', '/a', 'a'),
    ])
    store.dispose()
  })

  it('retains both question and permission directory errors from one refresh', async () => {
    const store = new WorkflowStore({
      getQuestions: async () => ({
        items: [],
        errors: [{ directory: '/q', code: 'question_failed' }],
        authoritativeDirectories: [],
        discoveryComplete: false,
      }),
      getPermissions: async () => ({
        items: [],
        errors: [{ directory: '/p', code: 'permission_failed' }],
        authoritativeDirectories: [],
        discoveryComplete: false,
      }),
      replyQuestion: async () => undefined,
      rejectQuestion: async () => undefined,
      replyPermission: async () => undefined,
    })

    await store.refresh()

    expect(store.snapshot.value.errors.map((error) => error.code)).toEqual([
      'question_failed',
      'permission_failed',
    ])
    store.dispose()
  })

  it('uses collision-free stable keys for directory and request identity', () => {
    expect(workflowKey('question', '/a:b', 'c'))
      .not.toBe(workflowKey('question', '/a', 'b:c'))
  })
})

describe('buildBlocks pure semantic projection', () => {
  it('projects task tools into subagent cards with normalized identity, session, summary, and four-state status', () => {
    const statuses = [
      ['pending', 'pending'],
      ['running', 'running'],
      ['completed', 'success'],
      ['failed', 'error'],
    ] as const

    for (const [wireStatus, expectedStatus] of statuses) {
      const part = normalizePart({
        id: `task-${wireStatus}`,
        sessionID: 's1',
        messageID: 'm1',
        type: 'tool',
        state: {
          status: wireStatus,
          input: { subagent_type: 'reviewer', description: 'Review the timeline' },
          metadata: { sessionId: 'ses_child', duration: 1250 },
          output: '<task id="ses_child" state="completed"><summary>Review complete</summary><task_result>All checks passed.</task_result></task>',
        },
        tool: 'task',
      } as unknown as MessageSkeleton['parts'][number])

      expect(buildBlocks([part], 'settled', 'assistant')).toMatchObject([{
        kind: 'subagent',
        agentName: 'reviewer',
        description: 'Review the timeline',
        sessionID: 'ses_child',
        status: expectedStatus,
        summary: 'Review complete',
        result: 'All checks passed.',
        durationMs: 1250,
      }])
    }
  })

  it('keeps task_status/task_output query tools as plain tool cards, not subagent cards', () => {
    for (const tool of ['task_status', 'task_output', 'task_status_all', 'agent_list']) {
      const part = normalizePart({
        id: `q-${tool}`, sessionID: 's1', messageID: 'm1', type: 'tool',
        state: { status: 'completed', input: {}, metadata: {}, output: 'query result' },
        tool,
      } as unknown as MessageSkeleton['parts'][number])
      const blocks = buildBlocks([part], 'settled', 'assistant')
      expect(blocks).toHaveLength(1)
      // 无 sessionId 的查询工具不得渲染为可点击/禁用的 subagent 死卡
      expect(blocks[0]?.kind).toBe('tool')
    }
  })

  it('strictly parses task XML and session notifications only in user text parts', () => {
    const task = normalizePart({
      id: 'notice-task', sessionID: 's1', messageID: 'm1', type: 'text',
      text: '<task id="ses_child" state="completed"><summary>Child complete\nextra</summary><task_result>Detailed result</task_result></task>',
    })
    const notify = normalizePart({
      id: 'notice-notify', sessionID: 's1', messageID: 'm1', type: 'text',
      text: '[session_notify v=1 from=ses_sender ts=2026-08-24T00:00:00Z]\nCross-session result\nmore',
    })

    expect(buildBlocks([task], 'settled', 'user')).toMatchObject([{
      kind: 'frameworkNotice', noticeKind: 'task', title: 'task complete',
      subtitle: 'Child complete', body: 'Detailed result', refID: 'ses_child', status: 'success',
    }])
    expect(buildBlocks([notify], 'settled', 'user')).toMatchObject([{
      kind: 'frameworkNotice', noticeKind: 'notify', title: '跨会话通知',
      subtitle: 'Cross-session result', body: 'Cross-session result\nmore', refID: 'ses_sender',
    }])
    expect(buildBlocks([task], 'settled', 'assistant')[0]?.kind).toBe('text')
  })

  it('fails closed for malformed or truncated task protocol text', () => {
    const malformed = [
      '<task id="ses_child"><summary>missing state</summary></task>',
      '<task state="completed"><summary>missing id</summary></task>',
      '<task id="ses_child" state="completed"><summary>truncated',
      'prefix <task id="ses_child" state="completed"></task>',
      '[session_notify from=ses_sender ts=now]\nmissing version',
    ]

    for (const [index, text] of malformed.entries()) {
      const part = normalizePart({ id: `bad-${index}`, sessionID: 's1', messageID: 'm1', type: 'text', text })
      expect(buildBlocks([part], 'settled', 'user')[0]?.kind).toBe('text')
    }
  })

  it('prefers a top-level wire tool name and classifies its presenter category', () => {
    const store = new SessionMessageStore('/work', 's1')
    const wire = {
      info: { id: 'm1', sessionID: 's1', role: 'assistant', time: { created: 1 } },
      parts: [{
        id: 'tool',
        sessionID: 's1',
        messageID: 'm1',
        type: 'tool',
        tool: 'read',
        state: { status: 'completed' },
      }],
    } as unknown as MessageSkeleton
    store.dispatch(authority(full([wire]), 0))
    const entity = store.snapshot.value.entities['m1']
    const tool = entity?.parts['tool']
    if (entity === undefined || tool === undefined) throw new Error('tool part missing')

    expect(tool).toMatchObject({ kind: 'tool', toolName: 'read', toolCategory: 'read' })
    expect(buildBlocks([tool], 'settled')).toMatchObject([
      { kind: 'tool', toolName: 'read', toolCategory: 'read' },
    ])
  })

  it('normalizes step-start and step-finish wire parts as semantic steps', () => {
    const store = new SessionMessageStore('/work', 's1')
    const wire: MessageSkeleton = {
      info: { id: 'm1', sessionID: 's1', role: 'assistant', time: { created: 1 } },
      parts: [
        { id: 'start', sessionID: 's1', messageID: 'm1', type: 'step-start' },
        { id: 'finish', sessionID: 's1', messageID: 'm1', type: 'step-finish' },
      ],
    }
    store.dispatch(authority(full([wire]), 0))
    const entity = store.snapshot.value.entities['m1']
    if (entity === undefined) throw new Error('message missing')

    expect(entity.partOrder.map((id) => entity.parts[id]?.kind)).toEqual(['step', 'step'])
    expect(buildBlocks(entity.partOrder.map((id) => entity.parts[id]!), 'settled').map((block) => block.kind))
      .toEqual(['step', 'step'])
  })

  it('retains question and unknown parts instead of silently hiding them', () => {
    const store = new SessionMessageStore('/work', 's1')
    const wire: MessageSkeleton = {
      info: { id: 'm1', sessionID: 's1', role: 'assistant', time: { created: 1 } },
      parts: [
        { id: 'q', sessionID: 's1', messageID: 'm1', type: 'question', state: {} },
        { id: 'future', sessionID: 's1', messageID: 'm1', type: 'future-part' },
      ],
    }
    store.dispatch(authority(full([wire]), 0))
    const entity = store.snapshot.value.entities['m1']
    if (entity === undefined) throw new Error('message missing')

    expect(buildBlocks(entity.partOrder.map((id) => entity.parts[id]!), 'settled').map((b) => b.kind))
      .toEqual(['question', 'unknown'])
  })
})
