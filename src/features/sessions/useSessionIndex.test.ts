import { effectScope, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { SessionsResult } from '../../api/contracts'
import { useSessionIndex } from './useSessionIndex'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const emptyPage: SessionsResult = { items: [], nextCursor: null, complete: true, degraded: false }

describe('useSessionIndex', () => {
  it('deleted digest 零网络并同步删除 normalized index', async () => {
    const listSessions = vi.fn().mockResolvedValue(emptyPage)
    const getSessionStatus = vi.fn().mockResolvedValue({})
    const getSessionDetails = vi.fn()
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref<string[]>([]),
      dependencies: { listSessions, getSessionStatus, getSessionDetails },
      immediate: false,
    }))!
    index.store.commitPage({
      items: [{
        id: 's', directory: '/repo', parentID: null, projectID: null, title: 's', agent: null,
        model: null, time: { created: 1, updated: 1, archived: null }, summary: null,
        tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null,
        tokens_cache_write: null, revert: null, partial: false, degraded: false,
      }], nextCursor: null, complete: true, degraded: false,
    }, true)

    index.onDigest({ type: 'session.digest', sessionID: 's', directory: '/repo', deleted: true })

    expect(index.fullMerged.value).toEqual([])
    expect(listSessions).not.toHaveBeenCalled()
    expect(getSessionDetails).not.toHaveBeenCalled()
    scope.stop()
  })

  it('deleted digest 夺取在途列表请求后同步结束 loading', async () => {
    const pendingPage = deferred<SessionsResult>()
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref<string[]>([]),
      dependencies: {
        listSessions: vi.fn().mockReturnValue(pendingPage.promise),
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
    }))!
    expect(index.loading.value).toBe(true)

    index.onDigest({ type: 'session.digest', sessionID: 's', directory: '/repo', deleted: true })

    expect(index.loading.value).toBe(false)
    pendingPage.resolve(emptyPage)
    await pendingPage.promise
    await Promise.resolve()
    expect(index.loading.value).toBe(false)
    scope.stop()
  })

  it('digest changed 批量详情按 changed IDs 定向同步 normalized index', async () => {
    const changedSession = {
      id: 'changed', directory: '/repo', parentID: null, projectID: null, title: 'changed', agent: null,
      model: null, time: { created: 1, updated: 2, archived: null }, summary: null,
      tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null,
      tokens_cache_write: null, revert: null, partial: false, degraded: false,
    }
    const getSessionDetails = vi.fn().mockResolvedValue({ sessions: [changedSession], missing: [] })
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref<string[]>([]),
      dependencies: {
        listSessions: vi.fn().mockResolvedValue(emptyPage),
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails,
      },
      immediate: false,
    }))!

    index.onDigest({ type: 'session.digest', sessionID: 'changed', directory: '/repo', changed: ['changed', 'sibling'] })
    await Promise.resolve()
    await Promise.resolve()

    expect(getSessionDetails).toHaveBeenCalledWith(
      ['changed', 'sibling'],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(index.store.entities.get('/repo\0changed')).toEqual(changedSession)
    scope.stop()
  })

  it("flush:'sync' 收藏 A→B→A 每次换集合都夺取请求所有权，旧 A 响应不得复活", async () => {
    const first = deferred<SessionsResult>()
    const second = deferred<SessionsResult>()
    const third = deferred<SessionsResult>()
    const listSessions = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise)
    const favorites = ref(['/a'])
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites,
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
    }))!

    favorites.value = ['/b']
    favorites.value = ['/a']
    expect(listSessions).toHaveBeenCalledTimes(3)

    third.reject(new Error('latest failed'))
    await Promise.resolve()
    first.resolve({ ...emptyPage, items: [{
      id: 'stale', directory: '/a', parentID: null, projectID: null, title: 'stale', agent: null,
      model: null, time: { created: 1, updated: 1, archived: null }, summary: null,
      tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null,
      tokens_cache_write: null, revert: null, partial: false, degraded: false,
    }] })
    second.resolve(emptyPage)
    await Promise.allSettled([first.promise, second.promise, third.promise])
    await Promise.resolve()

    expect(index.fullMerged.value).toEqual([])
    expect(index.error.value).toContain('latest failed')
    scope.stop()
  })
})
