/**
 * useSessionList 数据流测试：mock @/api/endpoints 全套 + fake timers。
 */
import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getDirectories,
  getSessionStatus,
  getSessions,
  type SessionsQuery,
} from '../api/endpoints'
import type { Page } from '../api/protocol'
import type { SessionSkeleton } from '../api/protocol'
import { useSessionList, type UseSessionListReturn } from './useSessionList'

vi.mock('../api/endpoints', () => ({
  getDirectories: vi.fn(),
  getSessions: vi.fn(),
  getSessionStatus: vi.fn(),
}))

const PAGE: Page<SessionSkeleton> = {
  items: [
    { id: 's1', title: '会话一', directory: '/p1', time: { updated: '2026-08-16T00:00:00Z' } },
    { id: 's2', title: '会话二', directory: '/p1', time: { updated: '2026-08-16T01:00:00Z' } },
  ],
  nextCursor: null,
  complete: true,
}

let scope: EffectScope | null = null

function setup(): UseSessionListReturn {
  scope = effectScope()
  return scope.run(() => useSessionList())!
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(getDirectories).mockReset().mockResolvedValue([])
  vi.mocked(getSessions).mockReset().mockResolvedValue(PAGE)
  vi.mocked(getSessionStatus).mockReset().mockResolvedValue({ s1: { type: 'idle' } })
})

afterEach(() => {
  scope?.stop()
  scope = null
  vi.useRealTimers()
})

describe('useSessionList', () => {
  it('load() fetches root sessions + statuses with the default (null) directory on creation', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(1)
    const q = vi.mocked(getSessions).mock.calls[0][0] as SessionsQuery
    expect(q.directory).toBeUndefined()
    expect(q.roots).toBe(true)
    expect(q.search).toBeUndefined()
    expect(q.limit).toBe(100)
    expect(getSessionStatus).toHaveBeenCalledWith(undefined)
    expect(list.sessions.value).toEqual(PAGE.items)
    expect(list.statuses.value).toEqual({ s1: { type: 'idle' } })
    expect(list.truncated.value).toBe(false)
    expect(list.loading.value).toBe(false)
    expect(list.error.value).toBeNull()
  })

  it('selectDirectory(d) refetches with the new directory', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.selectDirectory('/p2')
    expect(getSessions).toHaveBeenCalledTimes(2)
    const q = vi.mocked(getSessions).mock.calls[1][0] as SessionsQuery
    expect(q.directory).toBe('/p2')
    expect(list.directory.value).toBe('/p2')
    expect(getSessionStatus).toHaveBeenLastCalledWith('/p2')
  })

  it('search input debounces for 300ms before reloading', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(1)
    list.search.value = 'oc'
    await vi.advanceTimersByTimeAsync(299)
    expect(getSessions).toHaveBeenCalledTimes(1) // 未到期不拉
    await vi.advanceTimersByTimeAsync(1)
    expect(getSessions).toHaveBeenCalledTimes(2)
    const q = vi.mocked(getSessions).mock.calls[1][0] as SessionsQuery
    expect(q.search).toBe('oc')
  })

  it('digest for a listed session optimistically marks busy and schedules a throttled (≤1/5s) status refetch', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(100) // digest 到达于 t=100ms
    list.onDigest({ sessionID: 's1', directory: '/p1', updatedAt: 100, turnIncarnation: 1, turn: 2 })
    // 乐观 busy 立即生效（digest 不含 type，turnIncarnation/turn ⇒ 在跑 turn）
    expect(list.statuses.value.s1?.type).toBe('busy')
    expect(list.statuses.value.s1?.turn).toBe(2)
    // 节流窗口内未重拉
    await vi.advanceTimersByTimeAsync(4_899)
    expect(getSessionStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1) // t=5000：距上次 status 拉取整 5s
    expect(getSessionStatus).toHaveBeenCalledTimes(2)
    expect(list.statuses.value.s1?.type).toBe('idle') // 权威表覆盖乐观标记
  })

  it('multiple digests within the window coalesce into a single refetch', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(100)
    list.onDigest({ sessionID: 's1', updatedAt: 100, turn: 1 })
    list.onDigest({ sessionID: 's2', updatedAt: 101, turn: 1 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2) // 初始 1 + 合并后 1
  })

  it('digest without turn fields does not touch statuses but still refreshes', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 's1', updatedAt: 5 })
    expect(list.statuses.value.s1).toEqual({ type: 'idle' }) // 未被改写
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2)
  })

  it('digest for an unlisted session is ignored entirely', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 'ghost', updatedAt: 5, turn: 1 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(1) // 无额外重拉
    expect(list.statuses.value.ghost).toBeUndefined()
  })

  it('load error surfaces in error state and clears loading', async () => {
    vi.mocked(getSessions).mockReset().mockRejectedValueOnce(new Error('sidecar 不可达'))
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.error.value).toBe('sidecar 不可达')
    expect(list.loading.value).toBe(false)
    expect(list.sessions.value).toEqual([])
  })

  it('incomplete page sets the truncated hint', async () => {
    vi.mocked(getSessions).mockReset().mockResolvedValue({ ...PAGE, complete: false })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.truncated.value).toBe(true)
  })

  it('a stale in-flight load (directory switched mid-flight) does not clobber the new result', async () => {
    let resolveFirst!: (p: Page<SessionSkeleton>) => void
    vi.mocked(getSessions)
      .mockReset()
      .mockImplementationOnce(
        () => new Promise<Page<SessionSkeleton>>((r) => { resolveFirst = r }),
      )
      .mockResolvedValue({ ...PAGE, items: [{ id: 'new' }], complete: true })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0) // 初始 load#1 挂起
    list.selectDirectory('/p2') // 触发 load#2（getSessions 立即返回）
    await vi.advanceTimersByTimeAsync(0) // flush load#2 完成
    expect(list.sessions.value.map((s) => s.id)).toEqual(['new'])
    resolveFirst({ ...PAGE, items: [{ id: 'stale' }] }) // 旧响应晚到
    await vi.advanceTimersByTimeAsync(0)
    expect(list.sessions.value.map((s) => s.id)).toEqual(['new']) // 被 seq 丢弃
  })
})
