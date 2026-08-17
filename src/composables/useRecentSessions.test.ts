import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type Ref } from 'vue'
import { getSessions } from '../api/endpoints'
import type { SessionSkeleton } from '../api/protocol'
import { useRecentSessions } from './useRecentSessions'

vi.mock('../api/endpoints', () => ({ getSessions: vi.fn() }))

function sess(id: string, dir: string, updated?: string, archived?: string): SessionSkeleton {
  return {
    id,
    directory: dir,
    title: id,
    time: { updated, ...(archived ? { archived } : {}) },
  }
}

function page(items: SessionSkeleton[]) {
  return { items, nextCursor: null, complete: true }
}

/** 独立 effect scope 承载（onScopeDispose 清理可测）。 */
function setup(favs: string[]) {
  const favorites: Ref<string[]> = ref(favs)
  const scope = effectScope()
  let api!: ReturnType<typeof useRecentSessions>
  scope.run(() => {
    api = useRecentSessions({ favorites })
  })
  return { favorites, scope, api }
}

beforeEach(() => {
  vi.useRealTimers()
  vi.mocked(getSessions).mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useRecentSessions', () => {
  it('收藏集为空 → 零请求、空列表、无错误', async () => {
    const { api } = setup([])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(getSessions).not.toHaveBeenCalled()
    expect(api.sessions.value).toEqual([])
    expect(api.error.value).toBeNull()
  })

  it('并行拉取各收藏目录（roots=true, limit=20）→ 合并 desc 取前 10', async () => {
    vi.mocked(getSessions).mockImplementation(async (q) =>
      page(
        q.directory === '/p/a'
          ? [sess('a2', '/p/a', '2026-08-17T10:00:00Z'), sess('a1', '/p/a', '2026-08-15T10:00:00Z')]
          : [sess('b1', '/p/b', '2026-08-16T10:00:00Z')],
      ),
    )
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(3))
    expect(getSessions).toHaveBeenCalledTimes(2)
    expect(vi.mocked(getSessions).mock.calls[0][0]).toMatchObject({
      directory: '/p/a',
      roots: true,
      limit: 20,
    })
    expect(api.sessions.value.map((s) => s.id)).toEqual(['a2', 'b1', 'a1'])
  })

  it('archived 会话被过滤', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      page([
        sess('live', '/p/a', '2026-08-17T10:00:00Z'),
        sess('arch', '/p/a', '2026-08-17T11:00:00Z', '2026-08-17T12:00:00Z'),
      ]),
    )
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(1))
    expect(api.sessions.value[0].id).toBe('live')
  })

  it('time.updated 缺失/非法沉底；同时间戳按 id desc（对齐服务端平局规则）', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      page([
        sess('no-time', '/p/a'),
        sess('bad', '/p/a', 'not-a-date'),
        sess('bbb', '/p/a', '2026-08-17T10:00:00Z'),
        sess('aaa', '/p/a', '2026-08-17T10:00:00Z'),
      ]),
    )
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(4))
    expect(api.sessions.value.map((s) => s.id)).toEqual(['bbb', 'aaa', 'no-time', 'bad'])
  })

  it('合并超过 10 条截断', async () => {
    const many = Array.from({ length: 15 }, (_, i) =>
      sess(`s${String(i).padStart(2, '0')}`, '/p/a', `2026-08-01T00:${String(i).padStart(2, '0')}:00Z`),
    )
    vi.mocked(getSessions).mockResolvedValue(page(many))
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(10))
    expect(api.sessions.value[0].id).toBe('s14')
  })

  it('部分目录失败不阻塞：成功目录照常落地且无错误', async () => {
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.directory === '/p/bad') throw new Error('目录不可达')
      return page([sess('ok1', '/p/good', '2026-08-17T10:00:00Z')])
    })
    const { api } = setup(['/p/bad', '/p/good'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(1))
    expect(api.error.value).toBeNull()
  })

  it('全部失败 → error 置位；旧列表保留（不空白）', async () => {
    vi.mocked(getSessions).mockResolvedValueOnce(page([sess('old', '/p/a', '2026-08-17T10:00:00Z')]))
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(1))

    vi.mocked(getSessions).mockRejectedValue(new Error('网络中断'))
    await api.refresh()
    expect(api.error.value).toBe('网络中断')
    expect(api.sessions.value.map((s) => s.id)).toEqual(['old']) // 保留旧数据
  })

  it('收藏集变化 → 立刻重拉；在途旧响应作废（代次守卫）', async () => {
    let resolveFirst!: (v: ReturnType<typeof page>) => void
    vi.mocked(getSessions)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve as typeof resolveFirst
          }),
      )
      .mockResolvedValueOnce(page([sess('new', '/p/b', '2026-08-17T10:00:00Z')]))

    const { favorites, api } = setup(['/p/a'])
    await nextTick() // watch(favorites) 回调 flush
    favorites.value = ['/p/b'] // 首拉仍在途 → 触发第二次拉取
    await vi.waitFor(() => expect(api.sessions.value[0]?.id).toBe('new'))

    resolveFirst(page([sess('stale', '/p/a', '2026-08-18T10:00:00Z')])) // 旧响应迟到
    await vi.waitFor(() => expect(getSessions).toHaveBeenCalledTimes(2))
    await nextTick()
    await Promise.resolve()
    await Promise.resolve()
    expect(api.sessions.value.map((s) => s.id)).toEqual(['new']) // 迟到数据不落地
  })

  it('onDigest：5s trailing 节流——窗口内多次 digest 只重拉一次', async () => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(1)

    api.onDigest()
    api.onDigest()
    api.onDigest()
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getSessions).toHaveBeenCalledTimes(1) // 窗口内合并
    await vi.advanceTimersByTimeAsync(1)
    expect(getSessions).toHaveBeenCalledTimes(2) // trailing 一次
  })

  it('onResync 与 onDigest 共用同一节流窗口', async () => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)

    api.onDigest()
    await vi.advanceTimersByTimeAsync(2_000)
    api.onResync()
    await vi.advanceTimersByTimeAsync(2_999) // t=4999：未出窗 → 合并不重拉
    expect(getSessions).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1) // t=5000：trailing 一次
    expect(getSessions).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_000) // t=7000：若 resync 另起 timer 此处会多拉一次
    expect(getSessions).toHaveBeenCalledTimes(2)
  })

  it('scope 销毁 → 节流器清理（pending 刷新不再触发）', async () => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { scope, api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    api.onDigest()
    scope.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessions).toHaveBeenCalledTimes(1) // 销毁后零新请求
  })
})
