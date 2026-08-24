import { nextTick } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { ControlEvent } from '../../sse'
import { ErrorStore, SessionMessageStore } from '../../state'
import { createWorkspaceEventDispatcher } from './useWorkspaceEventBridge'

describe('createWorkspaceEventDispatcher', () => {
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
