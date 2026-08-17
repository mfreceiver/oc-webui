import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type Ref } from 'vue'
import { getSessions, getSessionStatus } from '../api/endpoints'
import type { SessionSkeleton, SessionStatusEntry } from '../api/protocol'
import { useRecentSessions } from './useRecentSessions'
import { normalizeDirKey } from './useProjectFavorites'

vi.mock('../api/endpoints', () => ({ getSessions: vi.fn(), getSessionStatus: vi.fn() }))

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
  vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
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

  /* ---------------- rev-1 修复回归 ---------------- */

  it('M4A-001 收藏换代：新代发起即清空旧数据；新代全败 → 诚实空 + error（不展示旧收藏数据）', async () => {
    vi.mocked(getSessions).mockResolvedValueOnce(page([sess('old', '/p/a', '2026-08-17T10:00:00Z')]))
    const { favorites, api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value.map((s) => s.id)).toEqual(['old']))

    let rejectB!: (reason: Error) => void
    vi.mocked(getSessions).mockImplementation(
      (q) =>
        new Promise((_, reject) => {
          if (q.directory === '/p/b') rejectB = reject
          else reject(new Error('不应再拉 /p/a')) // 新代只扇出 /p/b
        }),
    )
    favorites.value = ['/p/b'] // 换代（旧代成功数据属 /p/a）
    await nextTick()
    // 发起即解绑：loading 中旧列表已清空（诚实空）
    await vi.waitFor(() => expect(api.loading.value).toBe(true))
    expect(api.sessions.value).toEqual([])

    rejectB(new Error('目录 B 不可达')) // 新代全部失败
    await vi.waitFor(() => expect(api.error.value).toBe('目录 B 不可达'))
    expect(api.sessions.value).toEqual([]) // 不回填旧收藏数据
    expect(api.loading.value).toBe(false)
  })

  it('M4A-002 强制 refresh 取消在途 trailing timer：digest 后收藏变化 → 窗口到点不重复拉取', async () => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { favorites, api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(1)

    favorites.value = ['/p/b'] // 立即 refresh（应取消 timer；此处尚无 timer）
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(2)
    api.onDigest() // refresh 之后到达的 digest → 重排完整 5s 窗口
    await vi.advanceTimersByTimeAsync(5_000)
    // 未修复时：refresh 不清 pendingRefresh，timer 到点再拉一次（3 次）
    expect(getSessions).toHaveBeenCalledTimes(3) // 窗口到点 trailing 一次

    // 再验取消路径：digest 排定 → 收藏变化 refresh 吞掉 pending → 到点零拉取
    api.onDigest()
    favorites.value = ['/p/c']
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(4) // 仅收藏变化的立即拉取
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessions).toHaveBeenCalledTimes(4) // timer 被 refresh 取消
  })

  it('M4A-003 跨目录 statusMap：键 directory\\0sid 合并落地；换代后旧键作废；status 失败静默', async () => {
    vi.mocked(getSessions).mockImplementation(async (q) =>
      page(q.directory === '/p/a' ? [sess('sid-1', '/p/a')] : [sess('sid-2', '/p/b')]),
    )
    vi.mocked(getSessionStatus).mockImplementation(
      async (d): Promise<Record<string, SessionStatusEntry>> =>
        d === '/p/a' ? { 'sid-1': { type: 'busy' } } : { 'sid-2': { type: 'retry' } },
    )
    const { favorites, api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(2))
    expect(api.statuses.value['/p/a\u0000sid-1']).toEqual({ type: 'busy' })
    expect(api.statuses.value['/p/b\u0000sid-2']).toEqual({ type: 'retry' })
    expect(getSessionStatus).toHaveBeenCalledWith('/p/a')
    expect(getSessionStatus).toHaveBeenCalledWith('/p/b')

    // 换代 → 旧键作废（不残留）
    vi.mocked(getSessions).mockResolvedValue(page([sess('sid-3', '/p/c')]))
    vi.mocked(getSessionStatus).mockResolvedValue({ 'sid-3': { type: 'idle' } })
    favorites.value = ['/p/c']
    await vi.waitFor(() => expect(api.sessions.value.map((s) => s.id)).toEqual(['sid-3']))
    expect(Object.keys(api.statuses.value)).toEqual(['/p/c\u0000sid-3'])

    // status 拉取失败 → 静默降级：sessions 照常、statuses 空、无 error
    vi.mocked(getSessionStatus).mockRejectedValue(new Error('status 5xx'))
    await api.refresh()
    expect(api.sessions.value.map((s) => s.id)).toEqual(['sid-3'])
    expect(api.statuses.value).toEqual({})
    expect(api.error.value).toBeNull()
  })

  it('M4A-004 部分失败：partial=[失败目录] 且成功目录照常落地；全成刷新后 partial 复位', async () => {
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.directory === '/p/bad') throw new Error('目录不可达')
      return page([sess('ok1', '/p/good', '2026-08-17T10:00:00Z')])
    })
    const { api } = setup(['/p/bad', '/p/good'])
    await vi.waitFor(() => expect(api.sessions.value.map((s) => s.id)).toEqual(['ok1']))
    expect(api.partial.value).toEqual(['/p/bad'])
    expect(api.error.value).toBeNull() // 部分失败不伪装完整：partial 已披露

    vi.mocked(getSessions).mockResolvedValue(page([sess('ok1', '/p/good', '2026-08-17T10:00:00Z')]))
    await api.refresh()
    expect(api.partial.value).toEqual([])
    expect(api.error.value).toBeNull()
  })

  /* ---------------- N2 回归（activityByKey：截断前全量 merged 派生） ---------------- */

  it('N2 activityByKey：top-10 截断外的收藏目录仍在表内且值为其真实会话活动', async () => {
    const dirs = Array.from({ length: 12 }, (_, i) => `/p/d${String(i + 1).padStart(2, '0')}`)
    vi.mocked(getSessions).mockImplementation(async (q) => {
      const idx = dirs.indexOf(q.directory ?? '')
      return page([sess('s', q.directory ?? '', `2026-08-17T10:${String(idx).padStart(2, '0')}:00Z`)])
    })
    const { api } = setup(dirs)
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(10)) // top=10 截断

    // 全量活动表：12 个目录全部在表（截断外 2 个不丢）——排序数据源不依赖 top 10。
    expect(Object.keys(api.activityByKey.value)).toHaveLength(12)
    for (let i = 0; i < 12; i++) {
      expect(api.activityByKey.value[normalizeDirKey(dirs[i])]).toBe(
        Date.parse(`2026-08-17T10:${String(i).padStart(2, '0')}:00Z`),
      )
    }
  })

  it('N2 activityByKey：随 refresh 同代更新；archived 与非法时间不计入', async () => {
    vi.mocked(getSessions).mockImplementation(async (q) =>
      q.directory === '/p/a'
        ? page([sess('a1', '/p/a', '2026-08-17T10:00:00Z')])
        : page([sess('b1', '/p/b', '2026-08-16T10:00:00Z')]),
    )
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(2))
    expect(api.activityByKey.value[normalizeDirKey('/p/a')]).toBe(Date.parse('2026-08-17T10:00:00Z'))
    expect(api.activityByKey.value[normalizeDirKey('/p/b')]).toBe(Date.parse('2026-08-16T10:00:00Z'))

    // 刷新：a 会话更新；b 只有 archived 会话（merged 已过滤）→ b 不再贡献活动
    vi.mocked(getSessions).mockImplementation(async (q) =>
      q.directory === '/p/b'
        ? page([sess('arch', '/p/b', '2026-08-19T10:00:00Z', '2026-08-19T12:00:00Z')])
        : page([sess('a2', '/p/a', '2026-08-18T10:00:00Z'), sess('bad', '/p/a', 'not-a-date')]),
    )
    await api.refresh()
    expect(api.activityByKey.value[normalizeDirKey('/p/a')]).toBe(Date.parse('2026-08-18T10:00:00Z'))
    expect(api.activityByKey.value[normalizeDirKey('/p/b')]).toBeUndefined() // archived 过滤
  })

  it('N6 activityByKey：原型键目录名（__proto__ 与 constructor）不碰撞，活动时间正确记录', async () => {
    // normalizeDirKey('/__proto__') === '__proto__'（恰为原型键）：普通 {} 上写入会
    // 触发 setter/读继承属性 → 活动丢失 + NaN；Object.create(null) 下表为自有属性。
    const special = ['/__proto__', '/constructor']
    vi.mocked(getSessions).mockImplementation(async (q) =>
      page([sess('s1', q.directory ?? '', '2026-08-17T10:00:00Z')]),
    )
    const { api } = setup(special)
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(2))
    const t = Date.parse('2026-08-17T10:00:00Z')
    expect(api.activityByKey.value['__proto__']).toBe(t)
    expect(api.activityByKey.value['constructor']).toBe(t)
    expect(Number.isNaN(api.activityByKey.value['__proto__'])).toBe(false)
    expect(Number.isNaN(api.activityByKey.value['constructor'])).toBe(false)

    // 同目录两条会话（旧 + 新）→ max 取新者，排序消费端 Math.max 不 NaN
    vi.mocked(getSessions).mockImplementation(async (q) =>
      page([
        sess('s1', q.directory ?? '', '2026-08-16T10:00:00Z'),
        sess('s2', q.directory ?? '', '2026-08-17T10:00:00Z'),
      ]),
    )
    await api.refresh()
    expect(api.activityByKey.value['__proto__']).toBe(t)
    expect(api.activityByKey.value['constructor']).toBe(t)
  })
})
