import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type Ref } from 'vue'
import { getSessions, getSessionSkeleton, getSessionStatus } from '../api/endpoints'
import type { SessionSkeleton } from '../api/protocol'
import { useRecentSessions } from './useRecentSessions'
import { normalizeDirKey } from './useProjectFavorites'
import { clearSkeletonFetchCache } from './skeletonFetchCache'
import { clearSidDirectoryCache } from './sidDirectoryCache'

vi.mock('../api/endpoints', () => ({
  getSessions: vi.fn(),
  getSessionStatus: vi.fn(),
  getSessionSkeleton: vi.fn(),
}))

function sess(
  id: string,
  dir: string,
  updated?: string | number,
  archived?: string | number,
  parentID?: string,
): SessionSkeleton {
  return {
    id,
    directory: dir,
    title: id,
    ...(parentID ? { parentID } : {}),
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

/** v4 全局页（envelope {items,nextCursor,complete,degraded?}）。 */
function gpage(
  items: SessionSkeleton[],
  nextCursor: string | null,
  complete: boolean,
  degraded = false,
) {
  return { items, nextCursor, complete, ...(degraded ? { degraded: true as const } : {}) }
}

/** 冷启动到 global 视图就绪（getSessions 恰 1 次），返回 api 并清零计数。 */
async function setupGlobal(favs: string[], items: SessionSkeleton[]) {
  vi.mocked(getSessions).mockResolvedValue(gpage(items, null, true))
  const ctx = setup(favs)
  await vi.advanceTimersByTimeAsync(0)
  vi.mocked(getSessions).mockClear()
  return ctx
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

  it('全局单页拉取（parent=none）→ 合并 desc 取前 10', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      page([
        sess('a2', '/p/a', '2026-08-17T10:00:00Z'),
        sess('a1', '/p/a', '2026-08-15T10:00:00Z'),
        sess('b1', '/p/b', '2026-08-16T10:00:00Z'),
      ]),
    )
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(3))
    expect(getSessions).toHaveBeenCalledTimes(1)
    expect(vi.mocked(getSessions).mock.calls[0][0]).toMatchObject({
      parent: 'none',
      limit: 500,
    })
    expect(vi.mocked(getSessions).mock.calls[0][0]).not.toHaveProperty('directory')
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

  it('F2 会话定义收紧：subagent（parentID 非空）条目被过滤（防御纵深——服务端 roots 参数失效时兜底）', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      page([
        sess('sub', '/p/a', '2026-08-17T10:30:00Z', undefined, 'sess-root-1'),
        sess('root', '/p/a', '2026-08-17T10:00:00Z'),
      ]),
    )
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(1))
    expect(api.sessions.value[0].id).toBe('root')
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

  it('wire v4 数字 epoch ms time.updated 正确排序/活动时间（实测形状 {"updated":1787233344774}）', async () => {
    const base = new Date('2026-08-17T00:00:00Z').getTime()
    vi.mocked(getSessions).mockResolvedValue(
      page([
        sess('num-old', '/p/a', base),
        sess('num-new', '/p/a', base + 3_600_000),
        sess('iso-mid', '/p/a', '2026-08-17T00:30:00Z'),
        sess('num-bad', '/p/a', Number.NaN), // 数字但非法 → 沉底
      ]),
    )
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(4))
    expect(api.sessions.value.map((s) => s.id)).toEqual([
      'num-new',
      'iso-mid',
      'num-old',
      'num-bad',
    ])
    // activityByKey：数字时间戳同样贡献目录最近活动（截断前全量派生）
    expect(api.activityByKey.value[normalizeDirKey('/p/a')]).toBe(base + 3_600_000)
  })

  it('数字 archived（epoch ms）同样被过滤', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      page([
        sess('live', '/p/a', 1787209705651),
        sess('arch', '/p/a', 1787209705651, 1787233344774),
      ]),
    )
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(1))
    expect(api.sessions.value[0].id).toBe('live')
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

  it('单页成功：收藏目录条目落地且无错误', async () => {
    vi.mocked(getSessions).mockResolvedValue(page([sess('ok1', '/p/good', '2026-08-17T10:00:00Z')]))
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

    api.onDigest({ sessionID: 's1' })
    api.onDigest({ sessionID: 's1' })
    api.onDigest({ sessionID: 's1' })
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

    api.onDigest({ sessionID: 's1' })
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
    api.onDigest({ sessionID: 's1' })
    scope.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessions).toHaveBeenCalledTimes(1) // 销毁后零新请求
  })

  /* ---------------- rev-1 修复回归 ---------------- */

  it('M4A-001 收藏换代：新代发起即清空旧数据；新代全败 → 诚实空 + error（不展示旧收藏数据）', async () => {
    vi.mocked(getSessions).mockResolvedValueOnce(page([sess('old', '/p/a', '2026-08-17T10:00:00Z')]))
    const { favorites, api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value.map((s) => s.id)).toEqual(['old']))

    vi.mocked(getSessions).mockRejectedValue(new Error('全局端点不可达'))
    favorites.value = ['/p/b'] // 换代（旧代成功数据属 /p/a）
    await nextTick()
    // 发起即解绑：loading 中旧列表已清空（诚实空）
    await vi.waitFor(() => expect(api.loading.value).toBe(true))
    expect(api.sessions.value).toEqual([])

    await vi.waitFor(() => expect(api.error.value).toBe('全局端点不可达')) // 新代全部失败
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
    api.onDigest({ sessionID: 's1' }) // refresh 之后到达的 digest → 重排完整 5s 窗口
    await vi.advanceTimersByTimeAsync(5_000)
    // 未修复时：refresh 不清 pendingRefresh，timer 到点再拉一次（3 次）
    expect(getSessions).toHaveBeenCalledTimes(3) // 窗口到点 trailing 一次

    // 再验取消路径：digest 排定 → 收藏变化 refresh 吞掉 pending → 到点零拉取
    api.onDigest({ sessionID: 's1' })
    favorites.value = ['/p/c']
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(4) // 仅收藏变化的立即拉取
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessions).toHaveBeenCalledTimes(4) // timer 被 refresh 取消
  })

  it('M4A-003 跨目录 statusMap：键 directory\\0sid 合并落地；换代后旧键作废；status 失败静默', async () => {
    vi.mocked(getSessions).mockResolvedValue(page([sess('sid-1', '/p/a'), sess('sid-2', '/p/b')]))
    vi.mocked(getSessionStatus).mockResolvedValue({
      'sid-1': { type: 'busy' },
      'sid-2': { type: 'retry' },
    })
    const { favorites, api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(2))
    expect(api.statuses.value['/p/a\u0000sid-1']).toEqual({ type: 'busy' })
    expect(api.statuses.value['/p/b\u0000sid-2']).toEqual({ type: 'retry' })
    expect(getSessionStatus).toHaveBeenCalledTimes(1)
    expect(getSessionStatus).toHaveBeenCalledWith()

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
    expect(getSessionStatus).toHaveBeenCalledTimes(3)
    expect(getSessionStatus).toHaveBeenCalledWith()
  })

  /* ---------------- N2 回归（activityByKey：截断前全量 merged 派生） ---------------- */

  it('N2 activityByKey：top-10 截断外的收藏目录仍在表内且值为其真实会话活动', async () => {
    const dirs = Array.from({ length: 12 }, (_, i) => `/p/d${String(i + 1).padStart(2, '0')}`)
    vi.mocked(getSessions).mockResolvedValue(
      page(dirs.map((d, i) => sess(`s${i}`, d, `2026-08-17T10:${String(i).padStart(2, '0')}:00Z`))),
    )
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
    vi.mocked(getSessions).mockResolvedValue(
      page([sess('a1', '/p/a', '2026-08-17T10:00:00Z'), sess('b1', '/p/b', '2026-08-16T10:00:00Z')]),
    )
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(2))
    expect(api.activityByKey.value[normalizeDirKey('/p/a')]).toBe(Date.parse('2026-08-17T10:00:00Z'))
    expect(api.activityByKey.value[normalizeDirKey('/p/b')]).toBe(Date.parse('2026-08-16T10:00:00Z'))

    // 刷新：a 会话更新；b 只有 archived 会话（merged 已过滤）→ b 不再贡献活动
    vi.mocked(getSessions).mockResolvedValue(
      page([
        sess('a2', '/p/a', '2026-08-18T10:00:00Z'),
        sess('bad', '/p/a', 'not-a-date'),
        sess('arch', '/p/b', '2026-08-19T10:00:00Z', '2026-08-19T12:00:00Z'),
      ]),
    )
    await api.refresh()
    expect(api.activityByKey.value[normalizeDirKey('/p/a')]).toBe(Date.parse('2026-08-18T10:00:00Z'))
    expect(api.activityByKey.value[normalizeDirKey('/p/b')]).toBeUndefined() // archived 过滤
  })

  it('N6 activityByKey：原型键目录名（__proto__ 与 constructor）不碰撞，活动时间正确记录', async () => {
    // normalizeDirKey('/__proto__') === '__proto__'（恰为原型键）：普通 {} 上写入会
    // 触发 setter/读继承属性 → 活动丢失 + NaN；Object.create(null) 下表为自有属性。
    const special = ['/__proto__', '/constructor']
    vi.mocked(getSessions).mockResolvedValue(
      page(special.map((d, i) => sess(`s${i + 1}`, d, '2026-08-17T10:00:00Z'))),
    )
    const { api } = setup(special)
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(2))
    const t = Date.parse('2026-08-17T10:00:00Z')
    expect(api.activityByKey.value['__proto__']).toBe(t)
    expect(api.activityByKey.value['constructor']).toBe(t)
    expect(Number.isNaN(api.activityByKey.value['__proto__'])).toBe(false)
    expect(Number.isNaN(api.activityByKey.value['constructor'])).toBe(false)

    // 同目录两条会话（旧 + 新）→ max 取新者，排序消费端 Math.max 不 NaN
    // （全局 byId 去重语义下跨目录同 id 会合并——两目录用互异 id。）
    vi.mocked(getSessions).mockResolvedValue(
      page(
        special.flatMap((d, i) => [
          sess(`old${i}`, d, '2026-08-16T10:00:00Z'),
          sess(`new${i}`, d, '2026-08-17T10:00:00Z'),
        ]),
      ),
    )
    await api.refresh()
    expect(api.activityByKey.value['__proto__']).toBe(t)
    expect(api.activityByKey.value['constructor']).toBe(t)
  })

  /* ---------------- B2（rev-cgpt）：projectGroups 完整分组 / partial 截断披露 ---------------- */

  it('B2：单目录合并超全局 top → sessions 截断但 projectGroups 保留完整分组', async () => {
    const many = Array.from({ length: 15 }, (_, i) =>
      sess(`s${String(i).padStart(2, '0')}`, '/p/a', `2026-08-01T00:${String(i).padStart(2, '0')}:00Z`),
    )
    vi.mocked(getSessions).mockResolvedValue(page(many))
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(10)) // RECENT top-N 截断
    expect(api.projectGroups.value['p/a']).toHaveLength(15) // 展开数据源完整
    expect(api.projectGroups.value['p/a'].map((s) => s.id)[0]).toBe('s14') // 组内 desc
    expect(api.partial.value).toEqual([]) // 无请求失败 → partial 为空（截断启发式已删除，2026-08-19）
  })

  it('B2：多收藏项目会话总数超全局 top → 各项目分组完整（不受全局名额分配影响）', async () => {
    // 6 + 7 = 13 > top 10：全局 RECENT 只留 10 条，两目录分组各保全量。
    const a = Array.from({ length: 6 }, (_, i) => sess(`a${i}`, '/p/a', `2026-08-0${i + 1}T10:00:00Z`))
    const b = Array.from({ length: 7 }, (_, i) => sess(`b${i}`, '/p/b', `2026-08-1${i}T10:00:00Z`))
    vi.mocked(getSessions).mockResolvedValue(page([...a, ...b]))
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.sessions.value).toHaveLength(10))
    expect(api.projectGroups.value['p/a']).toHaveLength(6)
    expect(api.projectGroups.value['p/b']).toHaveLength(7)
  })

  it('B2：目录不同书写形式（尾斜杠/首斜杠变体）在 projectGroups 归并为同一键', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      page(
        ['/p/a', '/p/a/', '//p/a'].map((d) =>
          sess(`s-${d.replace(/\//g, '_')}`, d, '2026-08-17T10:00:00Z'),
        ),
      ),
    )
    const { api } = setup(['/p/a', '/p/a/', '//p/a'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(Object.keys(api.projectGroups.value)).toEqual(['p/a']) // 三种形式归并一键
    expect(api.projectGroups.value['p/a']).toHaveLength(3)
  })

})

/* ---------------- B5b-1 v4 全局模式（工单 §2.2 B5b-1「测试」行全列） ---------------- */

import { ApiError } from '../api/client'
import { __resetFavoritesFromStorage } from './useProjectFavorites'

function apiErr(code: string, httpStatus: number): ApiError {
  return new ApiError({ code, httpStatus, message: `mock ${code}` })
}

describe('useRecentSessions v4 全局模式（B5b-1）', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.mocked(getSessions).mockReset()
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('全局单次请求起步：parent=none + limit=500，无 directory；客户端分组 + RECENT 合并 desc', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      gpage(
        [
          sess('a2', '/p/a', '2026-08-17T10:00:00Z'),
          sess('b1', '/p/b', '2026-08-16T10:00:00Z'),
          sess('a1', '/p/a', '2026-08-15T10:00:00Z'),
          sess('x1', '/p/other', '2026-08-18T10:00:00Z'), // 非收藏目录：不进 RECENT
        ],
        null,
        true,
      ),
    )
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(getSessions).toHaveBeenCalledTimes(1)
    expect(vi.mocked(getSessions).mock.calls[0][0]).toEqual({ parent: 'none', limit: 500 })
    // RECENT = 收藏目录合并 desc（非收藏目录排除）
    expect(api.sessions.value.map((s) => s.id)).toEqual(['a2', 'b1', 'a1'])
    // 分组：normalize 键 → desc
    expect(Object.keys(api.groupsByKey.value).sort()).toEqual(['p/a', 'p/b'])
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['a2', 'a1'])
    expect(api.precise.value).toBe(true)
    expect(api.degraded.value).toBe(false)
    expect(api.hasMore.value).toBe(false)
    expect(api.partial.value).toEqual([])
  })

  it('statuses：全局单次 getSessionStatus；键 directory\\0sid（item 自身 directory）', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      gpage([sess('s1', '/p/a'), sess('s2', '/p/b')], null, true),
    )
    vi.mocked(getSessionStatus).mockResolvedValue({
      s1: { type: 'busy' },
      s2: { type: 'retry' },
    })
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(getSessionStatus).toHaveBeenCalledTimes(1)
    expect(api.statuses.value['/p/a\u0000s1']).toEqual({ type: 'busy' })
    expect(api.statuses.value['/p/b\u0000s2']).toEqual({ type: 'retry' })
    // status 失败静默降级（徽标缺省即可）
    vi.mocked(getSessionStatus).mockRejectedValue(new Error('status 5xx'))
    await api.refresh()
    expect(api.statuses.value).toEqual({})
    expect(api.error.value).toBeNull()
  })

  it('总量>500 → cursor 自动续页两页拉全（收藏目录仅第二页出现亦入组）', async () => {
    const page1Others = Array.from({ length: 499 }, (_, i) =>
      sess(`o${String(i).padStart(3, '0')}`, '/p/other', `2026-08-01T00:00:00Z`),
    )
    const page2 = [
      sess('late1', '/p/late', '2026-08-17T10:00:00Z'),
      sess('early1', '/p/late', '2026-08-16T10:00:00Z'),
    ]
    vi.mocked(getSessions)
      .mockResolvedValueOnce(gpage([...page1Others, sess('a1', '/p/a', '2026-08-15T10:00:00Z')], 'cur-2', false))
      .mockResolvedValueOnce(gpage(page2, null, true))
    const { api } = setup(['/p/a', '/p/late'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(getSessions).toHaveBeenCalledTimes(2)
    // 第二页带 cursor 续拉
    expect(vi.mocked(getSessions).mock.calls[1][0]).toMatchObject({ cursor: 'cur-2' })
    // 仅第二页出现的收藏目录入组 + 参与合并排序
    expect(api.groupsByKey.value['p/late'].map((s) => s.id)).toEqual(['late1', 'early1'])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['late1', 'early1', 'a1'])
    expect(api.precise.value).toBe(true)
  })

  it('某收藏组不足 10 条 → 不提前停，续读到精确终点（complete）', async () => {
    // 组 /p/a 仅 2 条但分两页到达；组 /p/b 首页已满 10 条。
    const bMany = Array.from({ length: 10 }, (_, i) =>
      sess(`b${String(i).padStart(2, '0')}`, '/p/b', `2026-08-10T00:00:00Z`),
    )
    vi.mocked(getSessions)
      .mockResolvedValueOnce(gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z'), ...bMany], 'cur-2', false))
      .mockResolvedValueOnce(gpage([sess('a2', '/p/a', '2026-08-16T10:00:00Z')], null, true))
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    // 若提前停（组满即止）则第二页不会拉取——/p/a 不足 10 必须续读
    expect(getSessions).toHaveBeenCalledTimes(2)
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['a1', 'a2'])
    expect(api.precise.value).toBe(true)
    expect(api.partial.value).toEqual([])
  })

  it('真空组 vs 未加载：未到精确终点空组 → partial 披露 + 不判「无会话」；precise 后空组 → partial 不含', async () => {
    // 未加载：5 页硬上限截断（未 complete）
    vi.mocked(getSessions).mockResolvedValue(gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z')], 'c', false))
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(getSessions).toHaveBeenCalledTimes(5) // 硬上限
    expect(api.hasMore.value).toBe(true)
    expect(api.precise.value).toBe(false)
    expect(api.groupsByKey.value['p/b']).toBeUndefined() // 未覆盖组无数据
    // 未到精确终点 → 全部未满 top-N 组披露为未完整覆盖（含已有部分数据的 /p/a），不判「无会话」
    expect(api.partial.value).toEqual(['p/a', 'p/b']) // B2：normalizeDirKey 键

    // 精确终点：complete && !degraded → /p/b 为真空组，partial 复位
    vi.mocked(getSessions).mockResolvedValue(gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z')], null, true))
    await api.refresh()
    expect(api.precise.value).toBe(true)
    expect(api.groupsByKey.value['p/b']).toBeUndefined()
    expect(api.partial.value).toEqual([]) // 真空组由视图层按 precise 判「无会话」
  })

  it('首屏直接 degraded（200+degraded:true+complete:true）→ 不判精确空组/计数，degraded 旗标暴露', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z')], null, true, true),
    )
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(getSessions).toHaveBeenCalledTimes(1) // 无 cursor 不自动续拉（complete）
    expect(api.degraded.value).toBe(true)
    expect(api.precise.value).toBe(false) // 不作精确判据
    expect(api.partial.value).toEqual(['p/a', 'p/b']) // degraded 下计数不精确（不判「无会话」）；B2 normalize 键
    expect(api.error.value).toBeNull()
  })

  it('续页 503 auxiliary_unavailable（带 cursor）→ 清 cursor 取无 cursor 降级页 + degraded + 不清零未覆盖收藏组', async () => {
    vi.mocked(getSessions)
      .mockResolvedValueOnce(gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z')], 'cur-2', false))
      .mockRejectedValueOnce(apiErr('auxiliary_unavailable', 503))
      .mockResolvedValueOnce(gpage([sess('b1', '/p/b', '2026-08-16T10:00:00Z')], null, true, true))
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(getSessions).toHaveBeenCalledTimes(3)
    // 第二次带 cursor；503 后第三次清 cursor（无 cursor 降级页）
    expect(vi.mocked(getSessions).mock.calls[1][0]).toMatchObject({ cursor: 'cur-2' })
    expect(vi.mocked(getSessions).mock.calls[2][0].cursor).toBeUndefined()
    // 未覆盖组不清零：/p/a 累积保留 + /p/b 由降级页补入
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['a1'])
    expect(api.groupsByKey.value['p/b'].map((s) => s.id)).toEqual(['b1'])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['a1', 'b1'])
    expect(api.degraded.value).toBe(true)
    expect(api.precise.value).toBe(false)
    expect(api.partial.value).toEqual(['p/a', 'p/b']) // 两组均不足 top（非精确态披露）；B2 normalize 键
    expect(api.error.value).toBeNull() // 503 降级页不置整体 error
  })

  it('400 invalid_cursor → 丢 cursor 重拉首页 + 指数退避（250/500/1000ms）；上限后降级无 cursor 单页', async () => {
    vi.useFakeTimers()
    let call = 0
    vi.mocked(getSessions).mockImplementation(async (q) => {
      call += 1
      // 带 cursor 的续页一律 invalid_cursor（模拟 keyset 指纹失配循环，R9）
      if (q.cursor !== undefined) throw apiErr('invalid_cursor', 400)
      // 退避上限后的无 cursor 全量单页（call 9）返回精确终点
      if (call === 9) return gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z')], null, true)
      return gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z')], 'cur-2', false)
    })
    const { api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    // call1（首页）→ call2（cursor 续页 invalid）→ 退避 250ms
    expect(call).toBe(2)
    await vi.advanceTimersByTimeAsync(249)
    expect(call).toBe(2) // 退避期内零请求
    await vi.advanceTimersByTimeAsync(1)
    expect(call).toBe(4) // 重拉首页 + 再遇 invalid（第二次退避 500ms）
    expect(vi.mocked(getSessions).mock.calls[2][0].cursor).toBeUndefined() // 丢 cursor 重拉首页
    await vi.advanceTimersByTimeAsync(499)
    expect(call).toBe(4)
    await vi.advanceTimersByTimeAsync(1)
    expect(call).toBe(6) // 第三次退避 1000ms 前
    await vi.advanceTimersByTimeAsync(999)
    expect(call).toBe(6)
    await vi.advanceTimersByTimeAsync(1)
    // 退避上限（3 次）后：无 cursor 全量单页收尾
    expect(call).toBe(9)
    expect(api.loading.value).toBe(false)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['a1'])
    expect(api.precise.value).toBe(true)
    expect(api.error.value).toBeNull()
  })

  it('5 页硬上限后 loadMore() 从存档 cursor 手动续拉（累积去重，不复用自动循环）', async () => {
    vi.mocked(getSessions).mockResolvedValue(gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z')], 'c', false))
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(getSessions).toHaveBeenCalledTimes(5)
    expect(api.hasMore.value).toBe(true)

    vi.mocked(getSessions).mockResolvedValueOnce(gpage([sess('a2', '/p/a', '2026-08-16T10:00:00Z')], null, true))
    await api.loadMore()
    expect(vi.mocked(getSessions).mock.calls[5][0]).toMatchObject({ cursor: 'c' })
    expect(api.hasMore.value).toBe(false)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['a1', 'a2'])
    expect(api.precise.value).toBe(true)
  })

  it('全局整体失败（首屏网络错）→ error 置位；同集刷新成功恢复（M4A-001 框架沿用）', async () => {
    vi.mocked(getSessions).mockResolvedValue(gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z')], null, true))
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.sessions.value.map((s) => s.id)).toEqual(['a1']))

    vi.mocked(getSessions).mockRejectedValue(new Error('全局请求 5xx'))
    await api.refresh()
    expect(api.error.value).toBe('全局请求 5xx')
    expect(api.sessions.value.map((s) => s.id)).toEqual(['a1']) // 同集保留旧列表（不空白）

    vi.mocked(getSessions).mockResolvedValue(gpage([sess('a2', '/p/a', '2026-08-18T10:00:00Z')], null, true))
    await api.refresh()
    expect(api.error.value).toBeNull()
    expect(api.sessions.value.map((s) => s.id)).toEqual(['a2'])
  })

  it('archived 过滤 + activityByKey 从全局数据派生（截断前快照，N2）', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      gpage(
        [
          sess('live', '/p/a', '2026-08-17T10:00:00Z'),
          sess('arch', '/p/b', '2026-08-18T10:00:00Z', '2026-08-18T12:00:00Z'),
          sess('x', '/p/other', '2026-08-19T10:00:00Z'),
        ],
        null,
        true,
      ),
    )
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(api.sessions.value.map((s) => s.id)).toEqual(['live']) // archived 排除
    expect(api.groupsByKey.value['p/b']).toBeUndefined() // archived-only 组无条目
    // activity 从全局数据派生（含非收藏目录 /p/other；archived 不计入）
    expect(api.activityByKey.value[normalizeDirKey('/p/a')]).toBe(Date.parse('2026-08-17T10:00:00Z'))
    expect(api.activityByKey.value[normalizeDirKey('/p/b')]).toBeUndefined()
    expect(api.activityByKey.value[normalizeDirKey('/p/other')]).toBe(Date.parse('2026-08-19T10:00:00Z'))
  })

  it('F2 会话定义收紧（v4 全局）：subagent（parentID 非空）不进 RECENT/groupsByKey（防御纵深——parent=none 失效时兜底）', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      gpage(
        [
          sess('sub', '/p/a', '2026-08-17T10:30:00Z', undefined, 'sess-root-1'),
          sess('root', '/p/a', '2026-08-17T10:00:00Z'),
        ],
        null,
        true,
      ),
    )
    const { api } = setup(['/p/a'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(api.sessions.value.map((s) => s.id)).toEqual(['root'])
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['root'])
  })

  it('刷新循环不影响 useProjectFavorites localStorage 收藏缓存', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/a', '/p/b']))
    __resetFavoritesFromStorage()
    vi.mocked(getSessions).mockResolvedValue(gpage([sess('a1', '/p/a', '2026-08-17T10:00:00Z')], null, true))
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    // 再刷新一次（同收藏集）
    await api.refresh()
    // cache 不误清空：localStorage 原样
    expect(JSON.parse(localStorage.getItem('oc-webui:project-favorites') ?? '[]')).toEqual([
      '/p/a',
      '/p/b',
    ])
    localStorage.removeItem('oc-webui:project-favorites')
    __resetFavoritesFromStorage()
  })

  /* ---------------- B2（rev-cgpt）：v4 全局模式 projectGroups / capped partial ---------------- */

  it('B2：全局模式多收藏组总数超 top → RECENT 截断但 projectGroups 各组完整（精确终点无披露）', async () => {
    // 6 + 7 = 13 > top 10：全局 RECENT 只留 10 条，两收藏组各保全量。
    const a = Array.from({ length: 6 }, (_, i) => sess(`a${i}`, '/p/a', `2026-08-0${i + 1}T10:00:00Z`))
    const b = Array.from({ length: 7 }, (_, i) => sess(`b${i}`, '/p/b', `2026-08-1${i}T10:00:00Z`))
    vi.mocked(getSessions).mockResolvedValue(gpage([...a, ...b], null, true))
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(api.sessions.value).toHaveLength(10) // 全局 top-N 截断
    expect(api.projectGroups.value['p/a']).toHaveLength(6) // 展开数据源完整
    expect(api.projectGroups.value['p/b']).toHaveLength(7)
    expect(api.partial.value).toEqual([]) // complete && !degraded：精确终点不披露
  })

  it('B2 partial：触达 5 页硬上限（全局合并限制）→ 已满 top 的收藏组同样披露可能不完整', async () => {
    // /p/a 组首页即满 10 条，但翻页被硬上限截断 → 组内容可能仍有未读 → 也标 partial。
    const a = Array.from({ length: 10 }, (_, i) =>
      sess(`a${String(i).padStart(2, '0')}`, '/p/a', `2026-08-1${i}T10:00:00Z`),
    )
    vi.mocked(getSessions).mockResolvedValue(gpage(a, 'c', false))
    const { api } = setup(['/p/a', '/p/b'])
    await vi.waitFor(() => expect(api.loading.value).toBe(false))
    expect(getSessions).toHaveBeenCalledTimes(5) // 硬上限（/p/b 未满 → 不提前停）
    expect(api.hasMore.value).toBe(true)
    expect(api.projectGroups.value['p/a']).toHaveLength(10)
    expect(api.partial.value).toEqual(['p/a', 'p/b']) // capped：满组与空组一并披露（normalize 键）
  })
})

/* ------------- T1：onDigest global-first（v4-adoption Task 1 / B1） ------------- */

describe('useRecentSessions T1 onDigest global-first（wire=4）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockReset()
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('B1：已知收藏目录 digest → 零逐目录请求，合并为一次 global refresh（parent=none）', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      gpage([sess('s1', '/p/a'), sess('s2', '/p/b')], null, true),
    )
    const { api } = setup(['/p/a', '/p/b'])
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(1)
    vi.mocked(getSessions).mockClear()

    // 已知收藏目录 digest——legacy 语义会走 directionalRefreshLegacy，global-first 必须绕开
    api.onDigest({ sessionID: 's1', directory: '/p/a', status: 'busy' })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getSessions).toHaveBeenCalledTimes(0) // 5s 窗口内合并，且零逐目录请求
    await vi.advanceTimersByTimeAsync(1)
    expect(getSessions).toHaveBeenCalledTimes(1) // 恰一次合并 global refresh
    // 全部调用均为 global 形态：无 directory/roots 逐目录参数
    for (const call of vi.mocked(getSessions).mock.calls) {
      expect(call[0]).toMatchObject({ parent: 'none', limit: 500 })
      expect(call[0]).not.toHaveProperty('directory')
      expect(call[0]).not.toHaveProperty('roots')
    }
  })

  it('B1：连续 digest 合并为一次 global refresh（不逐帧重拉）', async () => {
    vi.mocked(getSessions).mockResolvedValue(gpage([], null, true))
    const { api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getSessions).mockClear()

    api.onDigest({ sessionID: 's1', directory: '/p/a' })
    await vi.advanceTimersByTimeAsync(1_000)
    api.onDigest({ sessionID: 's2', directory: '/p/a' })
    await vi.advanceTimersByTimeAsync(1_000)
    api.onDigest({ sessionID: 's3', directory: '/p/a' })
    await vi.advanceTimersByTimeAsync(2_999)
    expect(getSessions).toHaveBeenCalledTimes(0) // 全程在窗
    await vi.advanceTimersByTimeAsync(1)
    expect(getSessions).toHaveBeenCalledTimes(1) // 三帧合一
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessions).toHaveBeenCalledTimes(1) // 不重复补拉
  })

  it('B1：global refresh 在途中收 digest → 不重入（完成出窗后至多一次 trailing）', async () => {
    let resolveFirst!: (v: ReturnType<typeof gpage>) => void
    vi.mocked(getSessions).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve as typeof resolveFirst
        }),
    )
    vi.mocked(getSessions).mockResolvedValueOnce(gpage([sess('s2', '/p/a')], null, true))
    const { api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(1) // 首拉在途

    api.onDigest({ sessionID: 's1', directory: '/p/a' }) // 刷新中收 digest
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getSessions).toHaveBeenCalledTimes(1) // 在途期间零新请求（不重入）

    resolveFirst(gpage([sess('s1', '/p/a')], null, true))
    await vi.advanceTimersByTimeAsync(1) // 出窗 → 恰一次 trailing 合并刷新
    expect(getSessions).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessions).toHaveBeenCalledTimes(2) // 无多余补拉
  })

  it('B1：deleted 帧 → global 列表定点移除（零网络请求，不调度任何刷新）', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      gpage([sess('s1', '/p/a', '2026-08-18T10:00:00Z'), sess('s2', '/p/a', '2026-08-17T10:00:00Z')], null, true),
    )
    const { api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1', 's2'])
    vi.mocked(getSessions).mockClear()

    api.onDigest({ sessionID: 's1', directory: '/p/a', deleted: true })
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2']) // 立即移除
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['s2'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessions).toHaveBeenCalledTimes(0) // deleted 定点移除不触发网络
  })

  it('T1 pageDegraded：envelope degraded 透出为列表页级降级旗标', async () => {
    vi.mocked(getSessions).mockResolvedValueOnce(
      gpage([sess('s1', '/p/a')], null, true, true),
    )
    const { api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    expect(api.pageDegraded.value).toBe(true)
    expect(api.degraded.value).toBe(true)

    vi.mocked(getSessions).mockResolvedValueOnce(gpage([sess('s1', '/p/a')], null, true))
    await api.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.pageDegraded.value).toBe(false)
  })
})

/* ------------- 任务 2：changed 定向 upsert（changed-refinement / wire=4 §7.2） ------------- */

describe('useRecentSessions 任务 2：global changed 定向精拉 upsert（wire=4）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockReset()
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
    vi.mocked(getSessionSkeleton).mockReset()
    clearSkeletonFetchCache()
    clearSidDirectoryCache()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('changed 命中已成员 sid → 定向精拉一次落地，窗口内零全量 refresh', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('s1', '/p/a', '2026-08-19T10:00:00Z'),
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-17T10:00:00Z'),
    ])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 1 })
    await vi.advanceTimersByTimeAsync(0)

    expect(getSessionSkeleton).toHaveBeenCalledTimes(1)
    expect(getSessionSkeleton).toHaveBeenCalledWith('s1', { directory: '/p/a' })
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1', 's2'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessions).toHaveBeenCalledTimes(0) // 精拉替代全量，不补拉
  })

  it('upsert 替换 + compareDesc 重排：skeleton 更新时间领先 → 移至头部（sessions + groupsByKey）', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('s2', '/p/a', '2026-08-20T10:00:00Z'),
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-17T10:00:00Z'),
    ])

    api.onDigest({ sessionID: 's2', directory: '/p/a', changed: ['s2'], updatedAt: 2 })
    await vi.advanceTimersByTimeAsync(0)

    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['s2', 's1'])
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('需求 1：changed upsert 更新 activityByKey → 跨项目最新活动随动（项目排序数据源；既有 groupsByKey 链路不受扰）', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('s1', '/p/b', '2026-08-22T10:00:00Z'),
    )
    const { api } = await setupGlobal(['/p/a', '/p/b'], [
      sess('s1', '/p/b', '2026-08-16T10:00:00Z'),
      sess('a1', '/p/a', '2026-08-20T10:00:00Z'),
    ])
    // 初始：/p/a 组内更新 > /p/b → 按 activity 排序 a 在前。
    expect(api.activityByKey.value['p/a']).toBe(Date.parse('2026-08-20T10:00:00Z'))
    expect(api.activityByKey.value['p/b']).toBe(Date.parse('2026-08-16T10:00:00Z'))

    api.onDigest({ sessionID: 's1', directory: '/p/b', changed: ['s1'], updatedAt: 12 })
    await vi.advanceTimersByTimeAsync(0)

    expect(getSessionSkeleton).toHaveBeenCalledWith('s1', { directory: '/p/b' })
    // upsert 后 /p/b 组内最新更新跃升；/p/a 组与 groupsByKey 不受扰。
    expect(api.activityByKey.value['p/b']).toBe(Date.parse('2026-08-22T10:00:00Z'))
    expect(api.activityByKey.value['p/a']).toBe(Date.parse('2026-08-20T10:00:00Z'))
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['a1'])
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('收藏域内新 sid 插入 fullMerged + groupsByKey（目录解析走帧 directory）', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('n1', '/p/a', '2026-08-19T10:00:00Z'),
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
    ])

    // n1 不在 fullMerged、无 sid 目录缓存 → 单 target 时允许使用帧 directory
    api.onDigest({ sessionID: 'n1', directory: '/p/a', changed: ['n1'], updatedAt: 3 })
    await vi.advanceTimersByTimeAsync(0)

    expect(getSessionSkeleton).toHaveBeenCalledWith('n1', { directory: '/p/a' })
    expect(api.sessions.value.map((s) => s.id)).toEqual(['n1', 's1'])
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['n1', 's1'])
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('skeleton directory 不在收藏域 → 跳过不插入，零副作用也不触发全量兜底', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('moved', '/p/other', '2026-08-21T10:00:00Z'),
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
    ])

    api.onDigest({ sessionID: 'moved', directory: '/p/other', changed: ['moved'], updatedAt: 4 })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1']) // 域外不引入
    expect(api.groupsByKey.value['p/other']).toBeUndefined()
    expect(api.activityByKey.value['p/other']).toBeUndefined()
    expect(getSessions).toHaveBeenCalledTimes(0) // 非 fallback——跳过即终态
  })

  it('skeleton 归档真值 → 从三视图定点移除（同 deleted 移除语义）', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('s1', '/p/a', '2026-08-18T10:00:00Z', '2026-08-18T12:00:00Z'), // archived
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-17T10:00:00Z'),
    ])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 5 })
    await vi.advanceTimersByTimeAsync(0)

    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2'])
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['s2'])
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('changed 缺省（旧 sidecar）→ 保留现行 5s 全量节流 fallback，零精拉', async () => {
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    api.onDigest({ sessionID: 's1', directory: '/p/a', status: 'busy' })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getSessions).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(getSessions).toHaveBeenCalledTimes(1) // 恰一次合并 global refresh
    expect(getSessionSkeleton).not.toHaveBeenCalled()
  })

  it('changed 空数组 → 视同缺省走全量节流', async () => {
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: [], updatedAt: 6 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessions).toHaveBeenCalledTimes(1)
    expect(getSessionSkeleton).not.toHaveBeenCalled()
  })

  it('targets 超 20（CHANGED_DISCOVERY_LIMIT 一致）→ 全量节流，零精拉', async () => {
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])
    const changed = Array.from({ length: 21 }, (_, i) => `s${i}`)

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed, updatedAt: 7 })
    await vi.advanceTimersByTimeAsync(5_000)

    expect(getSessionSkeleton).not.toHaveBeenCalled()
    expect(getSessions).toHaveBeenCalledTimes(1)
  })

  it('多 target 且目录不可解析（无 fullMerged 条目/无缓存/帧目录不适用）→ 全量节流', async () => {
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    // x1/x2 未知目录；多 target 时帧 directory 不作为解析来源
    api.onDigest({ sessionID: 'x1', directory: '/p/a', changed: ['x1', 'x2'], updatedAt: 8 })
    await vi.advanceTimersByTimeAsync(5_000)

    expect(getSessionSkeleton).not.toHaveBeenCalled()
    expect(getSessions).toHaveBeenCalledTimes(1)
  })

  it('精拉任一 reject → 一次性全量兜底（不重试风暴）', async () => {
    vi.mocked(getSessionSkeleton).mockRejectedValue(new Error('单查失败'))
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 9 })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(5_000)

    expect(getSessionSkeleton).toHaveBeenCalledTimes(1) // 失败后不再重试精拉
    expect(getSessions).toHaveBeenCalledTimes(1) // 恰一次兜底全量
  })

  it('gen 作废：精拉在途时 refresh 抢占 → 迟到 skeleton 整批丢弃', async () => {
    let resolveSkel!: (s: SessionSkeleton) => void
    vi.mocked(getSessionSkeleton).mockImplementation(
      () => new Promise<SessionSkeleton>((resolve) => { resolveSkel = resolve }),
    )
    const { api } = await setupGlobal(['/p/a'], [sess('old', '/p/a', '2026-08-16T10:00:00Z')])

    api.onDigest({ sessionID: 'old', directory: '/p/a', changed: ['old'], updatedAt: 10 })
    expect(getSessionSkeleton).toHaveBeenCalledTimes(1)

    vi.mocked(getSessions).mockResolvedValue(
      gpage([sess('fresh', '/p/a', '2026-08-18T10:00:00Z')], null, true),
    )
    await api.refresh() // gen++ 抢占
    resolveSkel(sess('old', '/p/a', '2026-08-19T10:00:00Z')) // 迟到结果
    await vi.advanceTimersByTimeAsync(10_000)

    expect(api.sessions.value.map((s) => s.id)).toEqual(['fresh']) // 迟到不落地
    expect(getSessions).toHaveBeenCalledTimes(1) // 也不叠加兜底全量
  })

  it('deleted 帧携带 changed → 提前定点移除优先，零网络（含零精拉）', async () => {
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-17T10:00:00Z'),
    ])

    api.onDigest({ sessionID: 's1', directory: '/p/a', deleted: true, changed: ['s1'], updatedAt: 11 })
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2']) // 立即移除
    await vi.advanceTimersByTimeAsync(10_000)

    expect(getSessionSkeleton).not.toHaveBeenCalled()
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('authoritative status 定点写与 changed 精拉同帧共存（两路互不挤占）', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('s1', '/p/a', '2026-08-19T10:00:00Z'),
    )
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    api.onDigest({
      sessionID: 's1',
      directory: '/p/a',
      status: 'busy',
      turn: 1,
      turnIncarnation: 2,
      changed: ['s1'],
      updatedAt: 12,
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(api.statuses.value['/p/a\u0000s1']).toMatchObject({ type: 'busy', turn: 1, turnIncarnation: 2 })
    expect(api.sessions.value[0]?.id).toBe('s1') // 精拉 upsert 同步落地
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('同 sid 连续 changed 帧 TTL 内经共享层合并为单次精拉（幂等落地）', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('s1', '/p/a', '2026-08-19T10:00:00Z'),
    )
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 13 })
    await vi.advanceTimersByTimeAsync(0)
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 14 })
    await vi.advanceTimersByTimeAsync(0)

    expect(getSessionSkeleton).toHaveBeenCalledTimes(1) // TTL 命中
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1'])
    expect(getSessions).toHaveBeenCalledTimes(0)
  })
})

/* ------------- Lane E1：子会话活动提升排序 + 本地标题更新 ------------- */

describe('useRecentSessions Lane E1：子会话活动提升排序（需求⑥）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockReset()
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
    vi.mocked(getSessionSkeleton).mockReset()
    clearSkeletonFetchCache()
    clearSidDirectoryCache()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('changed 子会话（带 parentID，父在列表）→ 父排序提升到正确位置；childActivityOf 返回正确时间戳', async () => {
    // 初始：s1（较旧）s2（较新）→ sessions 顺序 [s2, s1]
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 's1'), // 子会话，父=s1
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-17T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-18T10:00:00Z'),
    ])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])

    // child c1 的 changed → 子活动写入，s1 应提升到 s2 之前
    api.onDigest({ sessionID: 'c1', directory: '/p/a', changed: ['c1'], updatedAt: 20 })
    await vi.advanceTimersByTimeAsync(0)

    // s1 被 c1 的 2026-08-20 提升 → effectiveUpdated = max(s1.updated, c1.updated) = c1's ts
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['s1', 's2'])
    // childActivityOf 返回子活动时间戳
    const childTs = api.childActivityOf('/p/a', 's1')
    expect(childTs).toBe(Date.parse('2026-08-20T10:00:00Z'))
    // 无子活动的根返回 null
    expect(api.childActivityOf('/p/a', 's2')).toBeNull()
    expect(getSessions).toHaveBeenCalledTimes(0) // 精拉替代全量
  })

  it('父不在列表 / parentID 为空 → 不写入不重排', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValueOnce(
      sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 'nonexistent'), // 父不在列表
    )
    vi.mocked(getSessionSkeleton).mockResolvedValueOnce(
      sess('s3', '/p/a', '2026-08-19T10:00:00Z'), // 无 parentID（普通根）
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-17T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-18T10:00:00Z'),
    ])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])

    // 父不在列表 → 不写入
    api.onDigest({ sessionID: 'c1', directory: '/p/a', changed: ['c1'], updatedAt: 30 })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])
    expect(api.childActivityOf('/p/a', 's1')).toBeNull()
    expect(api.childActivityOf('/p/a', 's2')).toBeNull()

    // 无 parentID → 作为根 upsert，不触发子活动逻辑
    api.onDigest({ sessionID: 's3', directory: '/p/a', changed: ['s3'], updatedAt: 31 })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s3', 's2', 's1'])
    expect(api.childActivityOf('/p/a', 's3')).toBeNull()
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('多次 changed 取 max 不回退', async () => {
    vi.mocked(getSessionSkeleton)
      .mockResolvedValueOnce(
        sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 's1'), // 子会话，ts 较大
      )
      .mockResolvedValueOnce(
        sess('c2', '/p/a', '2026-08-16T10:00:00Z', undefined, 's1'), // 另一个子会话，ts 较小
      )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-17T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-18T10:00:00Z'),
    ])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])

    // 第一次 changed：c1 ts=2026-08-20 → s1 提升到 s2 前
    api.onDigest({ sessionID: 'c1', directory: '/p/a', changed: ['c1'], updatedAt: 40 })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1', 's2'])
    const tsAfterFirst = api.childActivityOf('/p/a', 's1')
    expect(tsAfterFirst).toBe(Date.parse('2026-08-20T10:00:00Z'))

    // 第二次 changed：c2 ts=2026-08-16（较小）→ 不回退
    api.onDigest({ sessionID: 'c2', directory: '/p/a', changed: ['c2'], updatedAt: 41 })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1', 's2']) // 排序不变
    const tsAfterSecond = api.childActivityOf('/p/a', 's1')
    expect(tsAfterSecond).toBe(Date.parse('2026-08-20T10:00:00Z')) // max 保留
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('全量刷新后 Map 清空、排序回后端顺序', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 's1'),
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-17T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-18T10:00:00Z'),
    ])
    // 子活动提升 s1
    api.onDigest({ sessionID: 'c1', directory: '/p/a', changed: ['c1'], updatedAt: 50 })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(api.childActivityOf('/p/a', 's1')).not.toBeNull()

    // 全量刷新（模拟后端新数据）
    vi.mocked(getSessions).mockResolvedValue(
      gpage([
        sess('s1', '/p/a', '2026-08-17T10:00:00Z'),
        sess('s2', '/p/a', '2026-08-18T10:00:00Z'),
      ], null, true),
    )
    await api.refresh()
    await vi.advanceTimersByTimeAsync(0)

    // Map 清空，排序回后端顺序（s2 更新）
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])
    expect(api.childActivityOf('/p/a', 's1')).toBeNull()
  })

  it('组合键：不同 directory 不串（同一父 sid 不同目录）', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 'root'),
    )
    const { api } = await setupGlobal(['/p/a', '/p/b'], [
      sess('root', '/p/a', '2026-08-17T10:00:00Z'),
      sess('root', '/p/b', '2026-08-17T10:00:00Z'), // 同名 root sid，不同目录
    ])
    // sessions 去重 id，只剩最后一条 /p/b 的 root；但 groupsByKey 保留两条
    expect(api.sessions.value.map((s) => s.id)).toEqual(['root'])

    // 子活动在 /p/a 目录下
    api.onDigest({ sessionID: 'c1', directory: '/p/a', changed: ['c1'], updatedAt: 60 })
    await vi.advanceTimersByTimeAsync(0)

    // /p/a 的 root 受提升；/p/b 的 root 不受影响（组合键不同）
    expect(api.childActivityOf('/p/a', 'root')).toBe(Date.parse('2026-08-20T10:00:00Z'))
    expect(api.childActivityOf('/p/b', 'root')).toBeNull()
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('子活动写入后 tie-break 仍稳定：effectiveUpdated 相同时按 id desc', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue(
      sess('c1', '/p/a', '2026-08-18T10:00:00Z', undefined, 's2'), // 子活动时间 = s2 自身时间
    )
    // s1 和 s2 在同一目录，s1.updated < s2.updated，c1.updated = s2.updated
    // s1 自身时间较旧但无子活动，s2 自身时间较新但子活动相同 → effectiveUpdated 相等
    // tie-break：id desc → 's2' < 's1'（字符串比较），所以 's1' 应在 's2' 之前（id desc 降序）
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-16T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-18T10:00:00Z'),
    ])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])

    // c1 的 ts = s2 的 updated → effectiveUpdated(s2) = max(s2.updated, c1.updated) = s2.updated
    // effectiveUpdated(s1) = s1.updated（无子活动）→ 不等，s2 仍领先
    api.onDigest({ sessionID: 'c1', directory: '/p/a', changed: ['c1'], updatedAt: 70 })
    await vi.advanceTimersByTimeAsync(0)

    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])
    expect(getSessions).toHaveBeenCalledTimes(0)
  })
})

describe('useRecentSessions Lane E1：本地标题更新 updateLocalTitle（需求⑤a 配套）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockReset()
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
    vi.mocked(getSessionSkeleton).mockReset()
    clearSkeletonFetchCache()
    clearSidDirectoryCache()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('三处同步更新（sessions/fullMerged/groupsByKey），命中返回 true', async () => {
    const { api } = await setupGlobal(['/p/a', '/p/b'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
      sess('s2', '/p/b', '2026-08-17T10:00:00Z'),
    ])

    const result = api.updateLocalTitle('s1', '新标题')

    expect(result).toBe(true)
    // sessions
    expect(api.sessions.value.find((s) => s.id === 's1')?.title).toBe('新标题')
    // fullMerged
    expect(api.fullMerged.value.find((s) => s.id === 's1')?.title).toBe('新标题')
    // groupsByKey
    expect(api.groupsByKey.value['p/a'].find((s) => s.id === 's1')?.title).toBe('新标题')
    // 其他条目不变
    expect(api.sessions.value.find((s) => s.id === 's2')?.title).toBe('s2')
  })

  it('未命中返回 false，不抛异常', async () => {
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
    ])

    const result = api.updateLocalTitle('nonexistent', '不可见')
    expect(result).toBe(false)
    // 现有条目不受影响
    expect(api.sessions.value.find((s) => s.id === 's1')?.title).toBe('s1')
  })
})
