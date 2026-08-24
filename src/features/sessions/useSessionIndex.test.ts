import { effectScope, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSkeletonV4, SessionsResult } from '../../api/contracts'
import { useSessionIndex } from './useSessionIndex'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function session(id: string, directory = '/repo', updated = 1, parentID: string | null = null): SessionSkeletonV4 {
  return {
    id,
    directory,
    parentID,
    projectID: null,
    title: id,
    agent: null,
    model: null,
    time: { created: updated, updated, archived: null },
    summary: null,
    tokens_input: null,
    tokens_output: null,
    tokens_reasoning: null,
    tokens_cache_read: null,
    tokens_cache_write: null,
    revert: null,
    partial: false,
    degraded: false,
  }
}

function page(items: SessionSkeletonV4[] = [], nextCursor: string | null = null, complete = true): SessionsResult {
  return { items, nextCursor, complete, degraded: false }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('useSessionIndex', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  })

  it("首屏拆为 parent:'none' 根索引与 parent:'all' 拓扑索引，均使用 limit:500", async () => {
    const listSessions = vi.fn().mockResolvedValue(page())
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
    }))!

    expect(index.loading.value).toBe(true)
    expect(index.loadPhase.value).toBe('initial')
    await flush()

    expect(listSessions).toHaveBeenCalledWith(
      expect.objectContaining({ parent: 'none', limit: 500 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(listSessions).toHaveBeenCalledWith(
      expect.objectContaining({ parent: 'all', limit: 500 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(index.loading.value).toBe(false)
    expect(index.loadPhase.value).toBe('idle')
    scope.stop()
  })

  it('root/topology 各自自动续页至 complete，并保持独立 cursor/complete', async () => {
    const listSessions = vi.fn().mockImplementation(async (query: { parent?: string; cursor?: string }) => {
      if (query.parent === 'none') {
        return query.cursor === undefined
          ? page([session('r1')], 'root-2', false)
          : page([session('r2', '/repo', 2)], null, true)
      }
      return query.cursor === undefined
        ? page([session('r1'), session('c1', '/repo', 3, 'r1')], 'topo-2', false)
        : page([session('c2', '/repo', 4, 'c1')], null, true)
    })
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
      immediate: false,
    }))!
    await index.refresh()

    expect(listSessions).toHaveBeenCalledTimes(4)
    expect(index.rootIndex.complete).toBe(true)
    expect(index.rootIndex.nextCursor).toBeNull()
    expect(index.topologyIndex.complete).toBe(true)
    expect(index.topologyIndex.nextCursor).toBeNull()
    expect(index.fullMerged.value.map((item) => item.id)).toEqual(['r2', 'r1'])
    expect(index.topologyIndex.entities.has('/repo\0c2')).toBe(true)
    scope.stop()
  })

  it('changed digest 在首屏全量请求中只入队，不取消 root 请求，结算后再精拉', async () => {
    const root = deferred<SessionsResult>()
    let rootSignal: AbortSignal | undefined
    const listSessions = vi.fn().mockImplementation((query: { parent?: string }, options?: { signal?: AbortSignal }) => {
      if (query.parent === 'none') {
        rootSignal = options?.signal
        return root.promise
      }
      return Promise.resolve(page())
    })
    const changed = session('changed', '/repo', 9)
    const getSessionDetails = vi.fn().mockResolvedValue({ sessions: [changed], missing: [] })
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails,
      },
      immediate: false,
    }))!

    const firstInitial = index.refresh()
    index.onDigest({ type: 'session.digest', sessionID: 'changed', directory: '/repo', changed: ['changed'] })
    await flush()
    expect(rootSignal?.aborted).toBe(false)
    expect(getSessionDetails).not.toHaveBeenCalled()

    root.resolve(page([session('root')]))
    await firstInitial
    await flush()
    expect(getSessionDetails).toHaveBeenCalledWith(
      ['changed'],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(index.rootIndex.entities.get('/repo\0changed')).toEqual(changed)
    scope.stop()
  })

  it('changed 精拉等待 root 与 topology 两个全量通道都结算，避免 topology 覆盖精拉结果', async () => {
    const root = deferred<SessionsResult>()
    const topology = deferred<SessionsResult>()
    const getSessionDetails = vi.fn().mockResolvedValue({ sessions: [session('changed')], missing: [] })
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions: vi.fn().mockImplementation((query: { parent?: string }) =>
          query.parent === 'none' ? root.promise : topology.promise,
        ),
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails,
      },
      immediate: false,
    }))!

    const refreshing = index.refresh()
    index.onDigest({ type: 'session.digest', sessionID: 'changed', directory: '/repo', changed: ['changed'] })
    root.resolve(page([session('root')]))
    await flush()

    expect(getSessionDetails).not.toHaveBeenCalled()

    topology.resolve(page())
    await refreshing
    await flush()
    expect(getSessionDetails).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('deleted digest 零网络删除双索引，且在途全量响应不得复活该 sid', async () => {
    const root = deferred<SessionsResult>()
    const stale = session('deleted')
    const listSessions = vi.fn().mockImplementation((query: { parent?: string }) =>
      query.parent === 'none' ? root.promise : Promise.resolve(page([stale])),
    )
    const getSessionDetails = vi.fn()
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails,
      },
      immediate: false,
    }))!

    const refreshing = index.refresh()
    index.onDigest({ type: 'session.digest', sessionID: 'deleted', directory: '/repo', deleted: true })
    root.resolve(page([stale]))
    await refreshing

    expect(index.rootIndex.entities.has('/repo\0deleted')).toBe(false)
    expect(index.topologyIndex.entities.has('/repo\0deleted')).toBe(false)
    expect(getSessionDetails).not.toHaveBeenCalled()
    scope.stop()
  })

  it('busy digest 保留 lastError，并继续使用稳定 status 投影', () => {
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions: vi.fn().mockResolvedValue(page()),
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
      immediate: false,
    }))!
    const lastError = { name: 'ProviderError', message: 'rate limited', at: 1, code: 'rate_limited' }

    index.onDigest({
      type: 'session.digest',
      sessionID: 'busy',
      directory: '/repo',
      status: 'busy',
      lastError,
    })

    expect(index.rootIndex.statuses.get('busy')).toEqual({ type: 'busy', lastError })
    scope.stop()
  })

  it('status-only digest 只更新状态，不启动 details、fallback 或全量刷新', async () => {
    const listSessions = vi.fn().mockResolvedValue(page())
    const getSessionDetails = vi.fn()
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails,
      },
      immediate: false,
    }))!

    index.onDigest({
      type: 'session.digest',
      sessionID: 'busy',
      directory: '/repo',
      status: 'busy',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await flush()

    expect(index.rootIndex.statuses.get('busy')).toEqual({ type: 'busy' })
    expect(getSessionDetails).not.toHaveBeenCalled()
    expect(listSessions).not.toHaveBeenCalled()
    scope.stop()
  })

  it('已有实体的 background refresh 静默，不暴露标题 loading', async () => {
    const background = deferred<SessionsResult>()
    let rootCalls = 0
    const listSessions = vi.fn().mockImplementation((query: { parent?: string }) => {
      if (query.parent === 'all') return Promise.resolve(page())
      rootCalls += 1
      return rootCalls === 1 ? Promise.resolve(page([session('root')])) : background.promise
    })
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
      immediate: false,
    }))!
    await index.refresh()

    const refreshing = index.refresh()
    expect(index.loadPhase.value).toBe('background')
    expect(index.loading.value).toBe(false)
    expect(index.sessions.value.map((item) => item.id)).toEqual(['root'])
    background.resolve(page([session('new', '/repo', 2)]))
    await refreshing
    expect(index.loadPhase.value).toBe('idle')
    scope.stop()
  })

  it('无 changed digest 在可见期按 5s trailing 合并为一次 background refresh', async () => {
    const listSessions = vi.fn().mockResolvedValue(page())
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
      immediate: false,
    }))!

    index.onDigest({ type: 'session.digest', sessionID: 'a', directory: '/repo' })
    index.onDigest({ type: 'session.digest', sessionID: 'b', directory: '/repo' })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(listSessions).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect(listSessions.mock.calls.filter(([query]) => query.parent === 'none')).toHaveLength(1)
    scope.stop()
  })

  it('60s 仅可见轮询；隐藏停止，恢复可见立即补刷', async () => {
    const listSessions = vi.fn().mockResolvedValue(page())
    const scope = effectScope()
    scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
      immediate: false,
    }))

    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(listSessions.mock.calls.filter(([query]) => query.parent === 'none')).toHaveLength(1)

    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    listSessions.mockClear()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(listSessions).not.toHaveBeenCalled()

    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(listSessions.mock.calls.filter(([query]) => query.parent === 'none')).toHaveLength(1)
    scope.stop()
  })

  it('topology 正常加载不触发 unknown 兼容标志，仅失败 degraded 后触发', async () => {
    const topology = deferred<SessionsResult>()
    const listSessions = vi.fn().mockImplementation((query: { parent?: string }) =>
      query.parent === 'none' ? Promise.resolve(page([session('root')])) : topology.promise,
    )
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
    }))!
    await flush()

    expect(index.topologyIndex.complete).toBe(false)
    expect(index.topologyIndex.degraded).toBe(false)
    expect(index.topologyComplete.value).toBe(true)

    topology.reject(new Error('topology failed'))
    await flush()
    expect(index.topologyIndex.complete).toBe(false)
    expect(index.topologyIndex.degraded).toBe(true)
    expect(index.topologyComplete.value).toBe(false)
    scope.stop()
  })

  it('topology 连续 10 页仍未 complete 时保留 cursor 并进入 degraded 上限态', async () => {
    let topologyCalls = 0
    const listSessions = vi.fn().mockImplementation((query: { parent?: string }) => {
      if (query.parent === 'none') return Promise.resolve(page([session('root')]))
      topologyCalls += 1
      return Promise.resolve(page(
        [session(`topology-${topologyCalls}`, '/repo', topologyCalls, 'root')],
        `topology-cursor-${topologyCalls}`,
        false,
      ))
    })
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
      immediate: false,
    }))!

    await index.refresh()

    expect(topologyCalls).toBe(10)
    expect(index.topologyState.value).toEqual({
      nextCursor: 'topology-cursor-10',
      complete: false,
      degraded: true,
    })
    expect(index.topologyComplete.value).toBe(false)
    scope.stop()
  })

  it('root 触及 5 页硬上限后暴露 append；append 仅显示尾部 loading 阶段', async () => {
    const append = deferred<SessionsResult>()
    let rootCalls = 0
    const listSessions = vi.fn().mockImplementation((query: { parent?: string }) => {
      if (query.parent === 'all') return Promise.resolve(page())
      rootCalls += 1
      if (rootCalls <= 5) return Promise.resolve(page([session(`r${rootCalls}`, '/repo', rootCalls)], `c${rootCalls}`, false))
      return append.promise
    })
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
      immediate: false,
    }))!
    await index.refresh()
    expect(index.hasMore.value).toBe(true)

    const appending = index.loadMore()
    expect(index.loadPhase.value).toBe('append')
    expect(index.loading.value).toBe(true)
    append.resolve(page([session('r6', '/repo', 6)]))
    await appending
    expect(index.loadPhase.value).toBe('idle')
    expect(index.loading.value).toBe(false)
    scope.stop()
  })

  it('root 每个收藏目录达到 10 条后提前暂停，仍保留 cursor 供完整项目清单继续加载', async () => {
    const nextPage = deferred<SessionsResult>()
    const listSessions = vi.fn().mockImplementation((query: { parent?: string; cursor?: string }) => {
      if (query.parent === 'all') return Promise.resolve(page())
      if (query.cursor === undefined) {
        return Promise.resolve(page(
          Array.from({ length: 10 }, (_, index) => session(`r${index}`, '/repo', index)),
          'root-next',
          false,
        ))
      }
      return nextPage.promise
    })
    const scope = effectScope()
    const index = scope.run(() => useSessionIndex({
      favorites: ref(['/repo']),
      dependencies: {
        listSessions,
        getSessionStatus: vi.fn().mockResolvedValue({}),
        getSessionDetails: vi.fn(),
      },
      immediate: false,
    }))!

    await index.refresh()
    expect(index.rootIndex.complete).toBe(false)
    expect(index.rootIndex.nextCursor).toBe('root-next')
    expect(index.hasMore.value).toBe(true)

    const appending = index.loadMore()
    expect(listSessions).toHaveBeenCalledWith(
      expect.objectContaining({ parent: 'none', limit: 500, cursor: 'root-next' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    nextPage.resolve(page([session('r10', '/repo', 10)]))
    await appending
    expect(index.projectGroups.value.repo).toHaveLength(11)
    scope.stop()
  })

  it("flush:'sync' 收藏 A→B→A 每次换集合都夺取双通道所有权，旧 A 响应不得复活", async () => {
    const first = deferred<SessionsResult>()
    const second = deferred<SessionsResult>()
    const third = deferred<SessionsResult>()
    const roots = [first, second, third]
    let rootCall = 0
    const listSessions = vi.fn().mockImplementation((query: { parent?: string }) => {
      if (query.parent === 'all') return Promise.resolve(page())
      return roots[rootCall++]!.promise
    })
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
    expect(rootCall).toBe(3)

    third.reject(new Error('latest failed'))
    first.resolve(page([session('stale', '/a')]))
    second.resolve(page())
    await Promise.allSettled([first.promise, second.promise, third.promise])
    await flush()

    expect(index.fullMerged.value).toEqual([])
    expect(index.error.value).toContain('latest failed')
    scope.stop()
  })
})
