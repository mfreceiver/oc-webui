import { nextTick } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { ControlEvent } from '../../sse'
import { SessionMessageStore } from '../../state'
import { createWorkspaceEventDispatcher } from './useWorkspaceEventBridge'

describe('createWorkspaceEventDispatcher', () => {
  it('digest→sync、qp→WorkflowStore、resync/needsResync→recovery（携 expanded IDs）', async () => {
    const store = new SessionMessageStore('/repo', 's1')
    const sync = { schedule: vi.fn() }
    const recovery = { resync: vi.fn().mockResolvedValue(undefined) }
    const workflow = { applyEvent: vi.fn() }
    const expanded = new Set(['m-expanded'])
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: (directory, sessionID) => directory === '/repo' && sessionID === 's1'
        ? { store, sync, recovery, expandedMessageIDs: expanded }
        : null,
      workflow,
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
    })

    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: 2 })
    dispatch.dispose()
    store.dispatch({ type: 'session.resync', directory: '/repo', sessionID: 's1', reason: 'gap' })
    await nextTick()

    expect(recovery.resync).not.toHaveBeenCalled()
  })

  it('routes digest structured lastError to the matching chat controller adapter', () => {
    const store = new SessionMessageStore('/repo', 's1')
    const setProviderError = vi.fn()
    const dispatch = createWorkspaceEventDispatcher({
      fallbackDirectory: () => '/repo',
      resolveSession: () => ({
        store,
        sync: { schedule: vi.fn() },
        recovery: { resync: vi.fn() },
        expandedMessageIDs: new Set(),
        setProviderError,
      }),
      workflow: { applyEvent: vi.fn() },
    })
    const lastError = {
      name: 'ProviderError', message: 'Quota exhausted', at: 1,
      code: 'provider_quota_exceeded' as const, provider: 'openai', retryAfter: 30,
    }

    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', lastError })
    expect(setProviderError).toHaveBeenCalledWith(lastError)
    dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', lastError: null })
    expect(setProviderError).toHaveBeenLastCalledWith(null)
  })
})
