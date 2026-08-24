import { effectScope, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSseAdapter, type ControlEvent } from '../../sse'
import { ErrorStore, SessionMessageStore } from '../../state'
import { createWorkspaceEventDispatcher } from './useWorkspaceEventBridge'

describe('createWorkspaceEventDispatcher', () => {
  const encoder = new TextEncoder()
  const epoch = '0123456789abcdef'
  async function flushStream(): Promise<void> {
    for (let index = 0; index < 6; index += 1) await Promise.resolve()
  }
  afterEach(() => vi.unstubAllGlobals())

  it('connects the token adapter through decode and bridge into the session store', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({
      start(value) { controller = value },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetchMock)
    const store = new SessionMessageStore('/repo', 's1')
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: (directory, sessionID) => directory === '/repo' && sessionID === 's1'
        ? { store, sync: { schedule: vi.fn() }, recovery: { resync: vi.fn() }, expandedMessageIDs: new Set() }
        : null,
      workflow: { applyEvent: vi.fn() }, errors: new ErrorStore(),
    })
    const scope = effectScope()
    const adapter = scope.run(() => useSseAdapter({
      target: { scope: 'token', sessionID: 's1' }, directory: '/repo',
      onEvent: dispatch, autoConnect: true,
    }))!
    await flushStream()
    controller?.enqueue(encoder.encode(
      `event: slimapi.meta\ndata: ${JSON.stringify({ subscriberId: 'sub', tokens: true, capabilities: { sseReplay: true, tokenFrameSeq: true }, epoch, seqBase: 0 })}\n\n`
      + `id: t:s1:${epoch}:1\nevent: message.part.delta\ndata: ${JSON.stringify({ sessionID: 's1', messageID: 'm1', partID: 'p1', text: 'Hello', seq: 1 })}\n\n`,
    ))
    await flushStream()

    expect(fetchMock.mock.calls[0]?.[0].toString()).toBe('/slimapi/sessions/s1/stream?v=4&directory=%2Frepo')
    expect(store.snapshot.value.entities.m1?.parts.p1?.text).toBe('Hello')
    adapter.dispose(); dispatch.dispose(); scope.stop()
  })

  it('delivers a global digest from the adapter to the bridge digest callback', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({
      start(value) { controller = value },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetchMock)
    const onDigest = vi.fn()
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo', resolveSession: () => null,
      workflow: { applyEvent: vi.fn() }, errors: new ErrorStore(), onDigest,
    })
    const scope = effectScope()
    const adapter = scope.run(() => useSseAdapter({
      target: { scope: 'global' }, onEvent: dispatch, autoConnect: true,
    }))!
    await flushStream()
    controller?.enqueue(encoder.encode(
      `event: slimapi.meta\ndata: ${JSON.stringify({ subscriberId: 'sub', tokens: false, capabilities: { sseReplay: true }, epoch, seqBase: 0 })}\n\n`
      + `id: g:${epoch}:1\nevent: session.digest\ndata: ${JSON.stringify({ sessionID: 's1', directory: '/repo', changed: ['s1'] })}\n\n`,
    ))
    await flushStream()

    expect(fetchMock.mock.calls[0]?.[0].toString()).toBe('/slimapi/events?v=4')
    expect(onDigest).toHaveBeenCalledWith(expect.objectContaining({ type: 'session.digest', sessionID: 's1', directory: '/repo' }))
    adapter.dispose(); dispatch.dispose(); scope.stop()
  })
  it('recovery 拒绝后有界退避重试且不产生 unhandledRejection', async () => {
    vi.useFakeTimers()
    const store = new SessionMessageStore('/repo', 's1')
    const failure = new Error('recovery unavailable')
    const recovery = { resync: vi.fn().mockRejectedValue(failure) }
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: () => ({
        store,
        sync: { schedule: vi.fn() },
        recovery,
        expandedMessageIDs: new Set(),
      }),
      workflow: { applyEvent: vi.fn() },
      errors: new ErrorStore(),
    })

    try {
      dispatch({ type: 'token.resync', reason: 'replay_gap', sessionID: 's1' })
      await vi.runAllTimersAsync()

      expect(recovery.resync).toHaveBeenCalledTimes(4)
      expect(vi.getTimerCount()).toBe(0)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      dispatch.dispose()
      process.off('unhandledRejection', unhandled)
      vi.useRealTimers()
    }
  })

  it('recovery owner 对 in-flight/retry 事件去重，并在会话替换时取消旧重试', async () => {
    vi.useFakeTimers()
    const oldStore = new SessionMessageStore('/repo', 's1')
    const newStore = new SessionMessageStore('/repo', 's1')
    // 显式联合类型初始值阻断 CFA 将 rejectOld 窄化为 null（赋值发生在闭包内，不参与外层流分析）
    let rejectOld = null as ((reason?: unknown) => void) | null
    const oldRecovery = {
      resync: vi.fn(() => new Promise<never>((_resolve, reject) => { rejectOld = reject })),
    }
    const newRecovery = { resync: vi.fn().mockResolvedValue(undefined) }
    let current = {
      store: oldStore,
      sync: { schedule: vi.fn() },
      recovery: oldRecovery,
      expandedMessageIDs: new Set<string>(),
    }
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: () => current,
      workflow: { applyEvent: vi.fn() },
      errors: new ErrorStore(),
    })

    try {
      dispatch({ type: 'token.resync', reason: 'replay_gap', sessionID: 's1' })
      dispatch({ type: 'token.resync', reason: 'replay_gap', sessionID: 's1' })
      expect(oldRecovery.resync).toHaveBeenCalledTimes(1)

      rejectOld?.(new Error('old session failed'))
      await Promise.resolve()
      dispatch({ type: 'token.resync', reason: 'replay_gap', sessionID: 's1' })
      expect(oldRecovery.resync).toHaveBeenCalledTimes(1)

      current = {
        store: newStore,
        sync: { schedule: vi.fn() },
        recovery: newRecovery,
        expandedMessageIDs: new Set<string>(),
      }
      dispatch({ type: 'token.resync', reason: 'replay_gap', sessionID: 's1' })
      await vi.runAllTimersAsync()

      expect(oldRecovery.resync).toHaveBeenCalledTimes(1)
      expect(newRecovery.resync).toHaveBeenCalledTimes(1)
    } finally {
      dispatch.dispose()
      vi.useRealTimers()
    }
  })

  it('dispose 会取消 recovery 的待重试 timer', async () => {
    vi.useFakeTimers()
    const store = new SessionMessageStore('/repo', 's1')
    const recovery = { resync: vi.fn().mockRejectedValue(new Error('offline')) }
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: () => ({
        store,
        sync: { schedule: vi.fn() },
        recovery,
        expandedMessageIDs: new Set(),
      }),
      workflow: { applyEvent: vi.fn() },
      errors: new ErrorStore(),
    })

    try {
      dispatch({ type: 'token.resync', reason: 'replay_gap', sessionID: 's1' })
      await Promise.resolve()
      dispatch.dispose()
      await vi.runAllTimersAsync()

      expect(recovery.resync).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('digest→sync、qp→WorkflowStore、resync/needsResync→recovery（携 expanded IDs）', async () => {
    const store = new SessionMessageStore('/repo', 's1')
    const sync = { schedule: vi.fn() }
    const recovery = { resync: vi.fn().mockResolvedValue(undefined) }
    const workflow = { applyEvent: vi.fn() }
    const errors = new ErrorStore()
    const expanded = new Set(['m-expanded'])
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: (directory, sessionID) => directory === '/repo' && sessionID === 's1'
        ? { store, sync, recovery, expandedMessageIDs: expanded }
        : null,
      workflow,
      errors,
    })

    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: 2 })
    expect(sync.schedule).toHaveBeenCalledWith({ operation: 'delta' })

    dispatch({
      type: 'qp', kind: 'question.asked', eventType: 'question.asked', directory: '/repo',
      properties: { id: 'q1', sessionID: 's1', questions: [] },
    })
    expect(workflow.applyEvent).toHaveBeenCalledTimes(1)

    dispatch({ type: 'token.resync', reason: 'replay_gap', sessionID: 's1' })
    await nextTick()
    expect(recovery.resync).toHaveBeenCalledWith({ revalidateMessageIDs: ['m-expanded'] })

    store.dispatch({ type: 'session.resync', directory: '/repo', sessionID: 's1', reason: 'gap' })
    await nextTick()
    expect(recovery.resync).toHaveBeenCalledTimes(1)
    errors.dispose()
  })

  it('digest revision 门控：相同 revision 不 schedule，变化才 schedule', () => {
    const store = new SessionMessageStore('/repo', 's1')
    const sync = { schedule: vi.fn() }
    const recovery = { resync: vi.fn().mockResolvedValue(undefined) }
    const errors = new ErrorStore()
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: (directory, sessionID) => directory === '/repo' && sessionID === 's1'
        ? { store, sync, recovery, expandedMessageIDs: new Set() }
        : null,
      workflow: { applyEvent: vi.fn() },
      errors,
    })

    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: 2 })
    expect(sync.schedule).toHaveBeenCalledTimes(1)
    // 相同 revision：消息域未变 → 跳过 delta
    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: 2 })
    expect(sync.schedule).toHaveBeenCalledTimes(1)
    // revision 变化 → schedule delta
    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: 3 })
    expect(sync.schedule).toHaveBeenCalledTimes(2)
    expect(sync.schedule).toHaveBeenLastCalledWith({ operation: 'delta' })
    // 但 store 的 revision 已被推进，同值再来依旧跳过
    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: 3 })
    expect(sync.schedule).toHaveBeenCalledTimes(2)
    errors.dispose()
  })

  it('digest 未携带 messagesRevision 时不 schedule（没变 → 什么都不做）', () => {
    const store = new SessionMessageStore('/repo', 's1')
    const sync = { schedule: vi.fn() }
    const errors = new ErrorStore()
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: (directory, sessionID) => directory === '/repo' && sessionID === 's1'
        ? { store, sync, recovery: { resync: vi.fn().mockResolvedValue(undefined) }, expandedMessageIDs: new Set() }
        : null,
      workflow: { applyEvent: vi.fn() },
      errors,
    })

    // store 已有 revision（首次 digest 建立），后续 digest 不带该字段 → 保守跳过
    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: 2 })
    expect(sync.schedule).toHaveBeenCalledTimes(1)
    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1' })
    expect(sync.schedule).toHaveBeenCalledTimes(1)
    // 缺席之后携带新 revision 的 digest 恢复正常门控
    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: 3 })
    expect(sync.schedule).toHaveBeenCalledTimes(2)
    errors.dispose()
  })

  it('把 token 事件规范化后派发到复合键匹配的 store', () => {
    const store = new SessionMessageStore('/repo', 's1')
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: () => ({
        store,
        sync: { schedule: vi.fn() },
        recovery: { resync: vi.fn() },
        expandedMessageIDs: new Set(),
      }),
      workflow: { applyEvent: vi.fn() },
      errors: new ErrorStore(),
    })

    const event: ControlEvent = {
      type: 'token.delta', sessionID: 's1', messageID: 'm1', partID: 'p1', text: 'hello', seq: 1,
    }
    dispatch(event)
    expect(store.snapshot.value.entities['m1']?.parts['p1']?.text).toBe('hello')
  })

  it('dispose 后停止 needsResync 观察，避免 workspace 卸载后继续恢复', async () => {
    const store = new SessionMessageStore('/repo', 's1')
    const recovery = { resync: vi.fn().mockResolvedValue(undefined) }
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: () => ({
        store,
        sync: { schedule: vi.fn() },
        recovery,
        expandedMessageIDs: new Set(),
      }),
      workflow: { applyEvent: vi.fn() },
      errors: new ErrorStore(),
    })

    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: 2 })
    dispatch.dispose()
    store.dispatch({ type: 'session.resync', directory: '/repo', sessionID: 's1', reason: 'gap' })
    await nextTick()

    expect(recovery.resync).not.toHaveBeenCalled()
  })

  it('routes digest lastError and independent global errors into separate error scopes', () => {
    const store = new SessionMessageStore('/repo', 's1')
    const errors = new ErrorStore()
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: () => ({
        store,
        sync: { schedule: vi.fn() },
        recovery: { resync: vi.fn() },
        expandedMessageIDs: new Set(),
      }),
      workflow: { applyEvent: vi.fn() },
      errors,
    })
    const lastError = {
      name: 'ProviderError', message: 'Quota exhausted', at: 1,
      code: 'provider_quota_exceeded' as const, provider: 'openai', retryAfter: 30,
    }

    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', lastError })
    expect(store.snapshot.value.lastError).toEqual(lastError)
    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', lastError: null })
    expect(store.snapshot.value.lastError).toBeNull()

    dispatch({
      type: 'session.error', eventID: 'g:aaaaaaaaaaaaaaaa:1', directory: '/repo',
      name: 'PluginError', message: 'Skill failed', at: 2, code: 'skill_parse_failed',
    })
    dispatch({
      type: 'session.error', eventID: 'g:aaaaaaaaaaaaaaaa:2',
      name: 'PluginError', message: 'Plugin failed', at: 3, code: 'plugin_load_failed',
    })
    expect(errors.workspace('/repo').map((error) => error.message)).toEqual(['Skill failed'])
    expect(errors.snapshot.value.applicationErrors.map((error) => error.message)).toEqual(['Plugin failed'])
  })
})
