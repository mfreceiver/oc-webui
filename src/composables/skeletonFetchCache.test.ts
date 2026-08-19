/**
 * skeletonFetchCache（changed-refinement 任务 1）单测：
 * in-flight 并发合并 / 成功短 TTL 命中与过期 / 失败透传且不缓存 /
 * 不同 sid 隔离 / 首调用者 directory 生效。fake timers 控制 TTL 时钟。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getSessionSkeleton } from '../api/endpoints'
import type { SessionSkeleton } from '../api/protocol'
import { clearSkeletonFetchCache, fetchSessionSkeletonCached } from './skeletonFetchCache'

vi.mock('../api/endpoints', () => ({
  getSessionSkeleton: vi.fn(),
}))

function skel(id: string, directory = '/p/a'): SessionSkeleton {
  return { id, directory, title: id }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(getSessionSkeleton).mockReset()
  clearSkeletonFetchCache()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('skeletonFetchCache', () => {
  it('同 sid 并发调用合并为一次网络请求，结果共享（directory 以首调用者为准）', async () => {
    let resolveFirst!: (s: SessionSkeleton) => void
    vi.mocked(getSessionSkeleton).mockImplementation(
      () => new Promise<SessionSkeleton>((resolve) => { resolveFirst = resolve }),
    )
    const p1 = fetchSessionSkeletonCached('s1', '/p/a')
    const p2 = fetchSessionSkeletonCached('s1', '/p/b') // 首调用者 /p/a 生效
    expect(getSessionSkeleton).toHaveBeenCalledTimes(1)
    expect(getSessionSkeleton).toHaveBeenCalledWith('s1', { directory: '/p/a' })

    resolveFirst(skel('s1'))
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual(skel('s1'))
    expect(r2).toEqual(skel('s1'))
  })

  it('成功后 TTL 内再查命中缓存（零新请求）；返回同一 skeleton 数据', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(skel('s1'))
    await fetchSessionSkeletonCached('s1', '/p/a')
    await vi.advanceTimersByTimeAsync(999) // TTL 1s 内
    const again = await fetchSessionSkeletonCached('s1', '/p/a')
    expect(getSessionSkeleton).toHaveBeenCalledTimes(1)
    expect(again).toEqual(skel('s1'))
  })

  it('TTL 过期后重发网络请求', async () => {
    vi.mocked(getSessionSkeleton)
      .mockResolvedValueOnce(skel('s1'))
      .mockResolvedValueOnce({ ...skel('s1'), title: '更新' })
    await fetchSessionSkeletonCached('s1', '/p/a')
    await vi.advanceTimersByTimeAsync(1_000) // 恰好过期（expiresAt > now 判定）
    const second = await fetchSessionSkeletonCached('s1', '/p/a')
    expect(getSessionSkeleton).toHaveBeenCalledTimes(2)
    expect(second.title).toBe('更新')
  })

  it('失败原样透传且不缓存——紧随其后的调用重新打网', async () => {
    vi.mocked(getSessionSkeleton)
      .mockRejectedValueOnce(new Error('瞬时不达'))
      .mockResolvedValueOnce(skel('s1'))
    await expect(fetchSessionSkeletonCached('s1', '/p/a')).rejects.toThrow('瞬时不达')
    // 失败不粘缓存：立即重试发第二次请求并成功
    const retry = await fetchSessionSkeletonCached('s1', '/p/a')
    expect(getSessionSkeleton).toHaveBeenCalledTimes(2)
    expect(retry).toEqual(skel('s1'))
  })

  it('在途失败同样合并为一次请求，且不缓存', async () => {
    let rejectFirst!: (reason: Error) => void
    vi.mocked(getSessionSkeleton).mockImplementation(
      () => new Promise<SessionSkeleton>((_, reject) => { rejectFirst = reject }),
    )
    const p1 = fetchSessionSkeletonCached('s1', '/p/a')
    const p2 = fetchSessionSkeletonCached('s1', '/p/a')
    rejectFirst(new Error('并发失败'))
    await expect(p1).rejects.toThrow('并发失败')
    await expect(p2).rejects.toThrow('并发失败')
    expect(getSessionSkeleton).toHaveBeenCalledTimes(1)

    // 失败清条目：下次重新打网
    vi.mocked(getSessionSkeleton).mockResolvedValueOnce(skel('s1'))
    await fetchSessionSkeletonCached('s1', '/p/a')
    expect(getSessionSkeleton).toHaveBeenCalledTimes(2)
  })

  it('不同 sid 互不影响（各自打网、各自 TTL）', async () => {
    vi.mocked(getSessionSkeleton).mockImplementation(async (sid) => skel(sid))
    await fetchSessionSkeletonCached('s1', '/p/a')
    await fetchSessionSkeletonCached('s2', '/p/a')
    expect(getSessionSkeleton).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(500) // s1/s2 均在各自 TTL 内
    await fetchSessionSkeletonCached('s1', '/p/a')
    await fetchSessionSkeletonCached('s2', '/p/a')
    expect(getSessionSkeleton).toHaveBeenCalledTimes(2) // 双双命中
    await vi.advanceTimersByTimeAsync(500) // s1/s2 双双过期
    await fetchSessionSkeletonCached('s1', '/p/a')
    await fetchSessionSkeletonCached('s2', '/p/a')
    expect(getSessionSkeleton).toHaveBeenCalledTimes(4)
  })
})
