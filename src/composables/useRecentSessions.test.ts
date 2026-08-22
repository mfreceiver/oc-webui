import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope, type Ref } from 'vue'
import { getSessions, getSessionStatus, postSessionDetails } from '../api/endpoints'
import type { BatchDetailsResponse, SessionSkeleton, SessionStatusEntry } from '../api/protocol'
import { useRecentSessions, sessionKey, rollupCompositeStatuses } from './useRecentSessions'
import { normalizeDirKey } from './useProjectFavorites'
import { clearSidDirectoryCache } from './sidDirectoryCache'

vi.mock('../api/endpoints', () => ({
  getSessions: vi.fn(),
  getSessionStatus: vi.fn(),
  getSessionSkeleton: vi.fn(),
  postSessionDetails: vi.fn(),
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

/**
 * 全部 scope 登记 + 根 afterEach 统一 stop：未 stop 的 scope 会把
 * visibilitychange listener / 轮询 interval 泄漏到共享 jsdom document，
 * 被后续用例的 dispatchEvent 重新武装（跨用例污染）。
 */
const liveScopes: EffectScope[] = []

/** 独立 effect scope 承载（onScopeDispose 清理可测）。 */
function setup(favs: string[]) {
  const favorites: Ref<string[]> = ref(favs)
  const scope = effectScope()
  liveScopes.push(scope)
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

/** §18 批量详情响应 fixture（POST /slimapi/sessions/details；skeleton 复用 sess() 形状）。 */
function bd(sessions: SessionSkeleton[], missing: string[] = []): BatchDetailsResponse {
  return { sessions, missing }
}

/** 可控延迟 promise（Major 2 并发乱序竞态测试用）。 */
function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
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
  for (const s of liveScopes) s.stop()
  liveScopes.length = 0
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

/* ------------- 任务 2：changed 定向批量精拉（changed-refinement / wire=4 §7.2 + §18 批量化） ------------- */

describe('useRecentSessions 任务 2：global changed 定向批量精拉 upsert（wire=4）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockReset()
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
    vi.mocked(postSessionDetails).mockReset()
    clearSidDirectoryCache()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('changed 命中已成员 sid → 批量精拉一次落地，窗口内零全量 refresh', async () => {
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('s1', '/p/a', '2026-08-19T10:00:00Z')]),
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-17T10:00:00Z'),
    ])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 1 })
    await vi.advanceTimersByTimeAsync(0)

    expect(postSessionDetails).toHaveBeenCalledTimes(1)
    expect(postSessionDetails).toHaveBeenCalledWith(['s1'])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1', 's2'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessions).toHaveBeenCalledTimes(0) // 批量精拉替代全量，不补拉
  })

  it('upsert 替换 + compareDesc 重排：skeleton 更新时间领先 → 移至头部（sessions + groupsByKey）', async () => {
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('s2', '/p/a', '2026-08-20T10:00:00Z')]),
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
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('s1', '/p/b', '2026-08-22T10:00:00Z')]),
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

    expect(postSessionDetails).toHaveBeenCalledWith(['s1'])
    // upsert 后 /p/b 组内最新更新跃升；/p/a 组与 groupsByKey 不受扰。
    expect(api.activityByKey.value['p/b']).toBe(Date.parse('2026-08-22T10:00:00Z'))
    expect(api.activityByKey.value['p/a']).toBe(Date.parse('2026-08-20T10:00:00Z'))
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['a1'])
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('收藏域内新 sid 插入 fullMerged + groupsByKey（批量端点全局路由，directory 由响应自带）', async () => {
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('n1', '/p/a', '2026-08-19T10:00:00Z')]),
    )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
    ])

    // n1 不在 fullMerged、无 sid 目录缓存——批量端点无需 directory 解析即可精拉
    api.onDigest({ sessionID: 'n1', directory: '/p/a', changed: ['n1'], updatedAt: 3 })
    await vi.advanceTimersByTimeAsync(0)

    expect(postSessionDetails).toHaveBeenCalledWith(['n1'])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['n1', 's1'])
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['n1', 's1'])
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('skeleton directory 不在收藏域 → 跳过不插入，零副作用也不触发全量兜底', async () => {
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('moved', '/p/other', '2026-08-21T10:00:00Z')]),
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
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('s1', '/p/a', '2026-08-18T10:00:00Z', '2026-08-18T12:00:00Z')]), // archived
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
    expect(postSessionDetails).not.toHaveBeenCalled()
  })

  it('changed 空数组 → 视同缺省走全量节流', async () => {
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: [], updatedAt: 6 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessions).toHaveBeenCalledTimes(1)
    expect(postSessionDetails).not.toHaveBeenCalled()
  })

  it('targets 去重后超 200（CHANGED_DISCOVERY_LIMIT 总量护栏）→ 回退全量节流，零批量', async () => {
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])
    const changed = Array.from({ length: 201 }, (_, i) => `s${i}`)

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed, updatedAt: 7 })
    await vi.advanceTimersByTimeAsync(5_000)

    expect(postSessionDetails).not.toHaveBeenCalled()
    expect(getSessions).toHaveBeenCalledTimes(1)
  })

  it('50 sid（恰单批上限）→ 恰一次批量调用，全量零补拉', async () => {
    vi.mocked(postSessionDetails).mockResolvedValue(bd([]))
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])
    const changed = Array.from({ length: 50 }, (_, i) => `s${i}`)

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed, updatedAt: 15 })
    await vi.advanceTimersByTimeAsync(0)

    expect(postSessionDetails).toHaveBeenCalledTimes(1)
    expect(vi.mocked(postSessionDetails).mock.calls[0][0]).toEqual(changed)
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('51 sid → 分两批（50 + 1）串行消化，不回退全量', async () => {
    vi.mocked(postSessionDetails).mockResolvedValue(bd([]))
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])
    const changed = Array.from({ length: 51 }, (_, i) => `s${i}`)

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed, updatedAt: 16 })
    await vi.advanceTimersByTimeAsync(0)

    expect(postSessionDetails).toHaveBeenCalledTimes(2)
    expect(vi.mocked(postSessionDetails).mock.calls[0][0]).toEqual(changed.slice(0, 50))
    expect(vi.mocked(postSessionDetails).mock.calls[1][0]).toEqual([changed[50]])
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('多 target 目录不可解析亦无碍——批量端点全局路由零 directory 依赖，直接批量精拉', async () => {
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('x1', '/p/a', '2026-08-19T10:00:00Z')], ['x2']),
    )
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    // x1/x2 无 fullMerged 条目、无 sid 目录缓存——旧逐 sid 点查需 directory 解析，批量端点免解析
    api.onDigest({ sessionID: 'x1', directory: '/p/unknown', changed: ['x1', 'x2'], updatedAt: 8 })
    await vi.advanceTimersByTimeAsync(0)

    expect(postSessionDetails).toHaveBeenCalledWith(['x1', 'x2'])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['x1', 's1']) // 响应自带 directory 落地
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('missing sid（「当前不可得」非「已删」）→ 从 sessions/fullMerged/groupsByKey/statuses 剔除；全量 refresh 带回', async () => {
    vi.mocked(getSessionStatus).mockResolvedValue({ s1: { type: 'busy' }, s2: { type: 'idle' } })
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-17T10:00:00Z'),
    ])
    expect(api.statuses.value['/p/a\u0000s2']).toEqual({ type: 'idle' })

    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('s1', '/p/a', '2026-08-19T10:00:00Z')], ['s2']),
    )
    api.onDigest({ sessionID: 's2', directory: '/p/a', changed: ['s1', 's2'], updatedAt: 17 })
    await vi.advanceTimersByTimeAsync(0)

    // s2 剔除：四缓存结构同步定点移除
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1'])
    expect(api.fullMerged.value.map((s) => s.id)).toEqual(['s1'])
    expect(api.groupsByKey.value['p/a'].map((s) => s.id)).toEqual(['s1'])
    expect(api.statuses.value['/p/a\u0000s2']).toBeUndefined()
    expect(api.statuses.value['/p/a\u0000s1']).toEqual({ type: 'busy' }) // 其余不受扰
    expect(getSessions).toHaveBeenCalledTimes(0) // 剔除不触发兜底

    // missing ≠ 已删：全量 refresh 对账带回
    vi.mocked(getSessions).mockResolvedValue(
      gpage(
        [sess('s1', '/p/a', '2026-08-19T10:00:00Z'), sess('s2', '/p/a', '2026-08-17T10:00:00Z')],
        null,
        true,
      ),
    )
    await api.refresh()
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1', 's2'])
  })

  it('批量 reject（503 重试耗尽/网络）→ 一次性全量兜底 + 旧缓存保留（不重试风暴）', async () => {
    vi.mocked(postSessionDetails).mockRejectedValue(new Error('批量端点不可达'))
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 9 })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(5_000)

    expect(postSessionDetails).toHaveBeenCalledTimes(1) // 失败后不再重试批量
    expect(getSessions).toHaveBeenCalledTimes(1) // 恰一次兜底全量
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1']) // 旧缓存保留
  })

  it('gen 作废：批量在途时 refresh 抢占 → 迟到结果整批丢弃', async () => {
    let resolveBatch!: (v: BatchDetailsResponse) => void
    vi.mocked(postSessionDetails).mockImplementation(
      () => new Promise<BatchDetailsResponse>((resolve) => { resolveBatch = resolve }),
    )
    const { api } = await setupGlobal(['/p/a'], [sess('old', '/p/a', '2026-08-16T10:00:00Z')])

    api.onDigest({ sessionID: 'old', directory: '/p/a', changed: ['old'], updatedAt: 10 })
    expect(postSessionDetails).toHaveBeenCalledTimes(1)

    vi.mocked(getSessions).mockResolvedValue(
      gpage([sess('fresh', '/p/a', '2026-08-18T10:00:00Z')], null, true),
    )
    await api.refresh() // gen++ 抢占
    resolveBatch(bd([sess('old', '/p/a', '2026-08-19T10:00:00Z')])) // 迟到结果
    await vi.advanceTimersByTimeAsync(10_000)

    expect(api.sessions.value.map((s) => s.id)).toEqual(['fresh']) // 迟到不落地
    expect(getSessions).toHaveBeenCalledTimes(1) // 也不叠加兜底全量
  })

  it('deleted 帧携带 changed → 提前定点移除优先，零网络（含零批量）', async () => {
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-18T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-17T10:00:00Z'),
    ])

    api.onDigest({ sessionID: 's1', directory: '/p/a', deleted: true, changed: ['s1'], updatedAt: 11 })
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2']) // 立即移除
    await vi.advanceTimersByTimeAsync(10_000)

    expect(postSessionDetails).not.toHaveBeenCalled()
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('authoritative status 定点写与 changed 批量精拉同帧共存（两路互不挤占）', async () => {
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('s1', '/p/a', '2026-08-19T10:00:00Z')]),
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
    expect(api.sessions.value[0]?.id).toBe('s1') // 批量精拉 upsert 同步落地
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('digest 保留结构化 provider lastError，并在 busy null 时清除', async () => {
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])
    const providerError = {
      code: 'provider_rate_limited',
      provider: 'openai',
      model: 'gpt-5.2',
      retryAfter: 12,
    }

    api.onDigest({ sessionID: 's1', directory: '/p/a', status: 'idle', lastError: providerError })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.statuses.value['/p/a\u0000s1']?.lastError).toStrictEqual(providerError)

    api.onDigest({ sessionID: 's1', directory: '/p/a', status: 'busy', lastError: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.statuses.value['/p/a\u0000s1']?.lastError).toBeUndefined()
  })

  it('同 sid 连续 changed 帧 → 每帧一次批量调用（共享 TTL 层随逐 sid 点查退役），落地幂等', async () => {
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('s1', '/p/a', '2026-08-19T10:00:00Z')]),
    )
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-18T10:00:00Z')])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 13 })
    await vi.advanceTimersByTimeAsync(0)
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 14 })
    await vi.advanceTimersByTimeAsync(0)

    expect(postSessionDetails).toHaveBeenCalledTimes(2) // 批量路径无 TTL 去重层——逐帧一次
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1']) // 幂等落地
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  /* ---------------- rev-sgpt 门控复审：Major 2（并发乱序覆盖）+ Major 3（RECENT 混入非收藏） ---------------- */

  it('Major 2：discovery 串行 coalesce——在途轮未完成时后续 digest 并入 pending（同 sid 永不并发），最终状态为最新轮结果', async () => {
    const d1 = deferred<BatchDetailsResponse>()
    const d2 = deferred<BatchDetailsResponse>()
    vi.mocked(postSessionDetails)
      .mockImplementationOnce(() => d1.promise)
      .mockImplementationOnce(() => d2.promise)
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-16T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-17T10:00:00Z'),
    ])

    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 21 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1) // 第一轮在途

    // 在途期间新 digest（同 sid + 新 sid）→ 并入 pending 去重，不并发发请求
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 22 })
    api.onDigest({ sessionID: 's2', directory: '/p/a', changed: ['s2'], updatedAt: 23 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1) // 仍 1 次——pending 合并生效

    // 第一轮完成（旧数据落地）→ 自动消费 pending 发起第二轮
    d1.resolve(bd([sess('s1', '/p/a', '2026-08-18T10:00:00Z')]))
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(2)
    expect(vi.mocked(postSessionDetails).mock.calls[1][0]).toEqual(['s1', 's2']) // 去重合并

    // 第二轮完成——最终状态为最新轮结果（逆序竞态在串行 coalesce 下结构性不可能）
    d2.resolve(bd([
      sess('s1', '/p/a', '2026-08-19T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-20T10:00:00Z'),
    ]))
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1']) // 最新轮时间戳生效
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('Major 2：旧轮 missing 不删新轮刚落地的会话（串行下晚到缺失仅作用于自己那轮）', async () => {
    const d1 = deferred<BatchDetailsResponse>()
    const d2 = deferred<BatchDetailsResponse>()
    vi.mocked(postSessionDetails)
      .mockImplementationOnce(() => d1.promise)
      .mockImplementationOnce(() => d2.promise)
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-17T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-16T10:00:00Z'),
    ])

    // 第一轮挂起（稍后返回 missing）；在途期间同 sid 再 digest → 并入 pending
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 24 })
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 25 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1)

    // 第一轮完成：missing s1 瞬时剔除 → 自动发起第二轮消费 pending
    d1.resolve(bd([], ['s1']))
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(2)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2']) // 第一轮 missing 生效（瞬时）

    // 第二轮带回新 s1——旧轮 missing 不得删掉新轮落地的会话
    d2.resolve(bd([sess('s1', '/p/a', '2026-08-19T10:00:00Z')]))
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s1', 's2']) // 新数据在，未被旧 missing 删
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('Major 3：全局快照含更高时间戳非收藏会话——changed upsert / missing 后 RECENT 均不混入非收藏条目', async () => {
    const { api } = await setupGlobal(['/p/a'], [
      sess('fav1', '/p/a', '2026-08-16T10:00:00Z'),
      sess('fav2', '/p/a', '2026-08-15T10:00:00Z'),
      sess('hot', '/p/other', '2026-08-25T10:00:00Z'), // 非收藏但时间戳最高（naive slice 必混入）
    ])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['fav1', 'fav2']) // 正常路径已过滤

    // changed upsert 路径：fav1 更新 → RECENT 重派生仍仅收藏条目
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('fav1', '/p/a', '2026-08-17T10:00:00Z')]),
    )
    api.onDigest({ sessionID: 'fav1', directory: '/p/a', changed: ['fav1'], updatedAt: 26 })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['fav1', 'fav2']) // 无 hot 混入
    expect(api.fullMerged.value.map((s) => s.id)).toContain('hot') // 全局快照保留

    // missing 路径：fav2 剔除 → RECENT 重派生仍不混入 hot
    vi.mocked(postSessionDetails).mockResolvedValue(bd([], ['fav2']))
    api.onDigest({ sessionID: 'fav2', directory: '/p/a', changed: ['fav2'], updatedAt: 27 })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['fav1']) // 无 hot
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('Major 3：已存在全局非收藏条目 changed 后更新保留于 fullMerged/activityByKey/projectGroups（不被误删）', async () => {
    const { api } = await setupGlobal(['/p/a'], [
      sess('fav1', '/p/a', '2026-08-16T10:00:00Z'),
      sess('nf', '/p/other', '2026-08-17T10:00:00Z'), // 非收藏但在全局快照
    ])
    expect(api.fullMerged.value.map((s) => s.id)).toContain('nf')
    expect(api.projectGroups.value['p/other']).toHaveLength(1)
    expect(api.activityByKey.value['p/other']).toBe(Date.parse('2026-08-17T10:00:00Z'))

    // nf 收到 changed → 更新保留（收藏域不再是 fullMerged 的剔除理由）
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('nf', '/p/other', '2026-08-18T10:00:00Z')]),
    )
    api.onDigest({ sessionID: 'nf', directory: '/p/other', changed: ['nf'], updatedAt: 28 })
    await vi.advanceTimersByTimeAsync(0)

    expect(api.fullMerged.value.find((s) => s.id === 'nf')?.time?.updated).toBe('2026-08-18T10:00:00Z') // 更新保留
    expect(api.activityByKey.value['p/other']).toBe(Date.parse('2026-08-18T10:00:00Z')) // 派生随动
    expect(api.projectGroups.value['p/other'].map((s) => s.id)).toEqual(['nf']) // 不误删
    expect(api.sessions.value.map((s) => s.id)).toEqual(['fav1']) // RECENT 仍仅收藏
    expect(api.groupsByKey.value['p/other']).toBeUndefined() // 收藏组视图不引入域外
    expect(getSessions).toHaveBeenCalledTimes(0)
  })

  it('Major（二轮门控）：跨代次 coalesce——旧轮代次过期仅弃旧代 pending，晚于全刷完成入队的新 digest 仍被第二轮消费', async () => {
    const dA = deferred<BatchDetailsResponse>()
    vi.mocked(postSessionDetails)
      .mockImplementationOnce(() => dA.promise)
      .mockResolvedValue(bd([sess('s1', '/p/a', '2026-08-23T10:00:00Z')]))
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-16T10:00:00Z')])

    // ① changed 精拉 A 在途（deferred 挂起）
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 40 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1)

    // ② 全量刷新 B 启动并完成（gen 递增、loading=false）
    vi.mocked(getSessions).mockResolvedValue(
      gpage([sess('s1', '/p/a', '2026-08-17T10:00:00Z')], null, true),
    )
    await api.refresh()
    expect(getSessions).toHaveBeenCalledTimes(1)

    // ③ 新 digest E 到达（loading=false、discoveryInFlight=true）→ 携新代 era 入 pending
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 41 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1) // 仍挂起——同 sid 未并发

    // ④ A 返回（代次过期）→ 旧轮丢弃但不清 E → runner 按 era 修剪后继续消费
    dA.resolve(bd([sess('s1', '/p/a', '2026-08-18T10:00:00Z')])) // 旧数据不得落地
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(2) // E 触发第二轮
    expect(vi.mocked(postSessionDetails).mock.calls[1][0]).toEqual(['s1'])

    // ⑤ E 的新数据最终落地（不依赖 5s 兜底；无叠加全量）
    expect(api.sessions.value[0]?.time?.updated).toBe('2026-08-23T10:00:00Z')
    expect(getSessions).toHaveBeenCalledTimes(1)
  })

  /* ---------------- rev-sgpt 三轮门控：覆盖判定与 gen 变化解耦 ---------------- */

  it('Major（三轮门控）：loadMore 续拉不构成覆盖——旧轮 targets 重入队 + pending E 仍被精拉', async () => {
    const dA = deferred<BatchDetailsResponse>()
    vi.mocked(postSessionDetails)
      .mockImplementationOnce(() => dA.promise)
      .mockResolvedValue(
        bd([
          sess('s1', '/p/a', '2026-08-24T10:00:00Z'),
          sess('s2', '/p/a', '2026-08-25T10:00:00Z'),
        ]),
      )
    // 冷启动翻页触硬上限（5 页 capped）→ hasMore=true，loadMore 可续拉
    vi.mocked(getSessions)
      .mockResolvedValueOnce(
        gpage(
          [sess('s1', '/p/a', '2026-08-16T10:00:00Z'), sess('s2', '/p/a', '2026-08-17T10:00:00Z')],
          'c1',
          false,
        ),
      )
      .mockResolvedValueOnce(gpage([], 'c2', false))
      .mockResolvedValueOnce(gpage([], 'c3', false))
      .mockResolvedValueOnce(gpage([], 'c4', false))
      .mockResolvedValueOnce(gpage([], 'c5', false))
      .mockResolvedValueOnce(gpage([], null, true)) // loadMore 续拉终点页（complete）
    const { api } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(api.hasMore.value).toBe(true)

    // ① A 精拉在途；② E（s2）并入 pending（discovery 在途）
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 60 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1)
    api.onDigest({ sessionID: 's2', directory: '/p/a', changed: ['s2'], updatedAt: 61 })
    await vi.advanceTimersByTimeAsync(0)

    // ③ loadMore 成功：gen 递增但**不推进覆盖代**（仅续拉旧页）
    await api.loadMore()
    expect(getSessions).toHaveBeenCalledTimes(6)

    // ④ A 返回（非覆盖性失效）→ targets 重入队，与 E 一并进第二轮消费
    dA.resolve(bd([sess('s1', '/p/a', '2026-08-18T10:00:00Z')])) // 旧数据不得落地
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(2)
    expect(vi.mocked(postSessionDetails).mock.calls[1][0]).toEqual(['s2', 's1'])

    // ⑤ 新数据落地；无叠加全量兜底
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])
    expect(api.sessions.value[0]?.time?.updated).toBe('2026-08-25T10:00:00Z')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessions).toHaveBeenCalledTimes(6)
  })

  it('Major（三轮门控）：同集 refresh 失败（保留旧列表）不构成覆盖——E 仍被精拉且无叠加兜底', async () => {
    const dA = deferred<BatchDetailsResponse>()
    vi.mocked(postSessionDetails)
      .mockImplementationOnce(() => dA.promise)
      .mockResolvedValue(
        bd([
          sess('s1', '/p/a', '2026-08-24T10:00:00Z'),
          sess('s2', '/p/a', '2026-08-25T10:00:00Z'),
        ]),
      )
    const { api } = await setupGlobal(['/p/a'], [
      sess('s1', '/p/a', '2026-08-16T10:00:00Z'),
      sess('s2', '/p/a', '2026-08-17T10:00:00Z'),
    ])

    // ① A 精拉在途
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 62 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1)

    // ② 同集 refresh 失败：gen 递增、loading 释放、旧列表保留（失败面语义）
    vi.mocked(getSessions).mockRejectedValueOnce(new Error('全量失败'))
    await api.refresh()
    expect(api.error.value).toBe('全量失败')
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1']) // 旧列表保留

    // ③ E（s2）在失败 refresh 完成后入队（A 仍挂起）
    api.onDigest({ sessionID: 's2', directory: '/p/a', changed: ['s2'], updatedAt: 63 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1)

    // ④ A 返回（非覆盖性失效）→ 重入队 → 与 E 一并进第二轮消费
    dA.resolve(bd([sess('s1', '/p/a', '2026-08-18T10:00:00Z')])) // 旧数据不得落地
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(2)
    expect(vi.mocked(postSessionDetails).mock.calls[1][0]).toEqual(['s2', 's1'])

    // ⑤ 新数据落地；无叠加多余全刷兜底（setup 计数已清——仅失败 refresh 的 1 次）
    expect(api.sessions.value.map((s) => s.id)).toEqual(['s2', 's1'])
    expect(api.sessions.value[0]?.time?.updated).toBe('2026-08-25T10:00:00Z')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessions).toHaveBeenCalledTimes(1) // 失败 refresh(1)，无叠加
  })

  /* ---------------- rev-sgpt 四轮门控：收藏所有权 epoch（ABA）+ 原始 era 重入队 ---------------- */

  it('Major（四轮门控）：收藏 A→B→A + 最终 refresh 失败——旧轮按 favEpoch 判弃，不重入队、不回填列表（fail-closed 空态保持）', async () => {
    const dA = deferred<BatchDetailsResponse>()
    vi.mocked(postSessionDetails).mockImplementationOnce(() => dA.promise)
    const { favorites, api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-16T10:00:00Z')])

    // A 所有权下精拉轮在途
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 70 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1)

    // 切 B：favEpoch 递增 + clearData + 全量落地
    vi.mocked(getSessions).mockResolvedValue(
      gpage([sess('b1', '/p/b', '2026-08-17T10:00:00Z')], null, true),
    )
    favorites.value = ['/p/b']
    await nextTick()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value.map((s) => s.id)).toEqual(['b1'])

    // 切回 A：refresh 失败 → fail-closed 空态（favEpoch 再递增——ABA：签名虽回到 A，epoch 已 +2）
    vi.mocked(getSessions).mockReset().mockRejectedValueOnce(new Error('回 A 失败'))
    favorites.value = ['/p/a']
    await nextTick()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.error.value).toBe('回 A 失败')
    expect(api.sessions.value).toEqual([]) // 空态

    // 旧 A 轮返回（签名比较会误判「同集」；epoch 判弃）→ 整轮丢弃
    dA.resolve(bd([sess('s1', '/p/a', '2026-08-18T10:00:00Z')]))
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1) // 不重入队 → 无第二次精拉
    expect(api.sessions.value).toEqual([]) // 不回填列表
  })

  it('Major（四轮门控）：成功 refresh 结算前失效——原始 era 重入队，结算后 coveredGen 严格 < 修剪，零多余精拉', async () => {
    const dA = deferred<BatchDetailsResponse>()
    vi.mocked(postSessionDetails).mockImplementationOnce(() => dA.promise)
    const { api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-16T10:00:00Z')])

    // 精拉轮在途（捕获原始 era）
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 80 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1)

    // refresh 发起（gen 递增）但 deferred 挂起未结算 → 旧轮先返回：非覆盖性失效 → 原始 era 重入队
    const dR = deferred<{ items: SessionSkeleton[]; nextCursor: string | null; complete: boolean }>()
    vi.mocked(getSessions).mockImplementationOnce(() => dR.promise)
    const refreshing = api.refresh()
    await vi.advanceTimersByTimeAsync(0)

    dA.resolve(bd([sess('s1', '/p/a', '2026-08-18T10:00:00Z')])) // 旧轮失效返回
    await vi.advanceTimersByTimeAsync(0)
    expect(api.sessions.value[0]?.time?.updated).toBe('2026-08-16T10:00:00Z') // 旧数据未落地
    expect(postSessionDetails).toHaveBeenCalledTimes(1) // loading 门：refresh 在途不消费重入队项

    // refresh 成功结算 → coveredGen 推进至高于原始 era.gen → 重入队 pending 被严格 < 修剪
    dR.resolve(gpage([sess('s1', '/p/a', '2026-08-20T10:00:00Z')], null, true))
    await refreshing
    await vi.advanceTimersByTimeAsync(0)

    expect(postSessionDetails).toHaveBeenCalledTimes(1) // 零多余精拉
    expect(api.sessions.value[0]?.time?.updated).toBe('2026-08-20T10:00:00Z') // 全刷数据落地
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessions).toHaveBeenCalledTimes(1) // 无叠加兜底
  })

  /* ---------------- rev-sgpt 五轮门控：watcher flush:'sync'（同 tick ABA 折叠）+ 集合真实相等 ---------------- */

  it('Major（五轮门控）：同 tick A→B→A（零 flush 间隔）——sync watcher 触发两次（epoch 0→1→2），旧 A 轮不重入队、不落地', async () => {
    const dA = deferred<BatchDetailsResponse>()
    vi.mocked(postSessionDetails).mockImplementationOnce(() => dA.promise)
    const { favorites, api } = await setupGlobal(['/p/a'], [sess('s1', '/p/a', '2026-08-16T10:00:00Z')])

    // A 所有权下精拉轮在途（捕获原始 era：favEpoch=0）
    api.onDigest({ sessionID: 's1', directory: '/p/a', changed: ['s1'], updatedAt: 90 })
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1)

    // 同 tick ABA：两次替换间零 nextTick/await/timer flush——sync watcher 每次变更
    // 即时触发（pre-flush 会折叠成一次、只看到最终 A → epoch 漏递增 → 旧轮复活）
    vi.mocked(getSessions)
      .mockResolvedValueOnce(gpage([sess('b1', '/p/b', '2026-08-17T10:00:00Z')], null, true)) // B refresh
      .mockRejectedValueOnce(new Error('回 A 失败')) // A refresh 失败
    favorites.value = ['/p/b']
    favorites.value = ['/p/a'] // 同步紧邻，无任何 flush
    await vi.advanceTimersByTimeAsync(0)

    // watcher 触发两次（未折叠）⇒ epoch 评估两次（0→1→2）
    expect(getSessions).toHaveBeenCalledTimes(2)
    // B 轮发起即 clearData（M4A-001）+ A 轮失败 → fail-closed 空态
    expect(api.error.value).toBe('回 A 失败')
    expect(api.sessions.value).toEqual([])

    // 旧 A 轮返回（轮捕获 favEpoch=0 ≠ 当前 2）→ 所有权判弃：不重入队、不落地
    dA.resolve(bd([sess('s1', '/p/a', '2026-08-18T10:00:00Z')]))
    await vi.advanceTimersByTimeAsync(0)
    expect(postSessionDetails).toHaveBeenCalledTimes(1) // 无第二次精拉（不重入队）
    expect(api.sessions.value).toEqual([]) // 不回填列表（fail-closed 保持）
  })

  /* ---------------- rev-sgpt 六轮门控：dirsSignature 无歧义编码（所有权解绑防绕过） ---------------- */

  it("Major（六轮门控）：签名碰撞组 {'a\\u0001b'} vs {'a','b'}——第二组切换即解绑清空，失败后不保留第一组数据", async () => {
    // 第一组：单目录 '/a\u0001b'（合法 POSIX 路径——仅禁 '/' 与 NUL）成功落地
    const { favorites, api } = await setupGlobal(['/a\u0001b'], [
      sess('c1', '/a\u0001b', '2026-08-16T10:00:00Z'),
    ])
    expect(api.sessions.value.map((s) => s.id)).toEqual(['c1'])

    // 切换到碰撞组 ['/a','/b']（旧 '\u0001' 拼接签名相同 → 解绑被绕过）+ refresh 失败
    vi.mocked(getSessions).mockReset().mockRejectedValueOnce(new Error('碰撞组失败'))
    favorites.value = ['/a', '/b']
    await nextTick()
    // 发起即解绑（M4A-001 诚实空）：不展示旧收藏集数据
    expect(api.sessions.value).toEqual([])
    await vi.advanceTimersByTimeAsync(0)
    expect(api.error.value).toBe('碰撞组失败')
    // 失败 fail-closed：仍为空态，第一组数据不保留
    expect(api.sessions.value).toEqual([])
    expect(api.fullMerged.value).toEqual([])
  })
})

/* ------------- Lane E1：子会话活动提升排序 + 本地标题更新 ------------- */

describe('useRecentSessions Lane E1：子会话活动提升排序（需求⑥）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockReset()
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
    vi.mocked(postSessionDetails).mockReset()
    clearSidDirectoryCache()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('changed 子会话（带 parentID，父在列表）→ 父排序提升到正确位置；childActivityOf 返回正确时间戳', async () => {
    // 初始：s1（较旧）s2（较新）→ sessions 顺序 [s2, s1]
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 's1')]), // 子会话，父=s1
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
    vi.mocked(postSessionDetails)
      .mockResolvedValueOnce(
        bd([sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 'nonexistent')]), // 父不在列表
      )
      .mockResolvedValueOnce(
        bd([sess('s3', '/p/a', '2026-08-19T10:00:00Z')]), // 无 parentID（普通根）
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
    vi.mocked(postSessionDetails)
      .mockResolvedValueOnce(
        bd([sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 's1')]), // 子会话，ts 较大
      )
      .mockResolvedValueOnce(
        bd([sess('c2', '/p/a', '2026-08-16T10:00:00Z', undefined, 's1')]), // 另一个子会话，ts 较小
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
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 's1')]),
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
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('c1', '/p/a', '2026-08-20T10:00:00Z', undefined, 'root')]),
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
    vi.mocked(postSessionDetails).mockResolvedValue(
      bd([sess('c1', '/p/a', '2026-08-18T10:00:00Z', undefined, 's2')]), // 子活动时间 = s2 自身时间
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
    vi.mocked(postSessionDetails).mockReset()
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


/* ---------------- T7（ux-batch-d #6）：composite busy 拓扑 ---------------- */

describe('useRecentSessions T7 composite busy（#6）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockReset()
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
    clearSidDirectoryCache()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** topology 显式开启的 setup（默认关闭时既有消费者零变化）。 */
  function setupTopo(favs: string[]) {
    const favorites: Ref<string[]> = ref(favs)
    const scope = effectScope()
    liveScopes.push(scope)
    let api!: ReturnType<typeof useRecentSessions>
    scope.run(() => {
      api = useRecentSessions({ favorites, topology: true })
    })
    return { favorites, scope, api }
  }

  /** 按 parent 分发：'none'→根列表页，'all'→拓扑页。 */
  function mockByParent(roots: SessionSkeleton[], topo: SessionSkeleton[]) {
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if ((q as { parent?: string } | undefined)?.parent === 'all') return gpage(topo, null, true)
      return gpage(roots, null, true)
    })
  }

  it('C1：拓扑请求确为 parent:all；三层树 A←B←C（仅 A 在根列表）C busy → A/B 均聚合 C，A selfBusy=false', async () => {
    const roots = [sess('A', '/p/a')]
    const topo = [sess('B', '/p/a', undefined, undefined, 'A'), sess('C', '/p/a', undefined, undefined, 'B')]
    mockByParent(roots, topo)
    vi.mocked(getSessionStatus).mockResolvedValue({ C: { type: 'busy' } })
    const { api } = setupTopo(['/p/a'])
    await vi.waitFor(() => expect(api.topologyComplete.value).toBe(true))
    const topoCall = vi.mocked(getSessions).mock.calls.find((c) => (c[0] as { parent?: string }).parent === 'all')
    expect(topoCall).toBeDefined()
    expect(topoCall![0]).toMatchObject({ parent: 'all', limit: 500 })
    const ca = api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!
    const cb = api.compositeStatuses.value.get(sessionKey('/p/a', 'B'))!
    expect(ca.selfBusy).toBe(false) // idle root + busy descendant
    expect(ca.busyChildCount).toBe(1)
    expect(ca.busyChildTitleSamples).toEqual(['C'])
    expect(cb.busyChildCount).toBe(1)
  })

  it('C2：sessionKey() 复合键；双目录各自唯一 sid 两棵树互不串扰；环不死循环（三色防护）', async () => {
    expect(sessionKey('/a', 's1')).toBe('/a\u0000s1')
    // 双目录：/a 树 A←B（B busy）；/b 树 D idle
    mockByParent([sess('A', '/a'), sess('D', '/b')], [sess('B', '/a', undefined, undefined, 'A')])
    vi.mocked(getSessionStatus).mockResolvedValue({ B: { type: 'busy' } })
    const { api } = setupTopo(['/a', '/b'])
    await vi.waitFor(() => expect(api.topologyComplete.value).toBe(true))
    expect(api.compositeStatuses.value.get(sessionKey('/a', 'A'))!.busyChildCount).toBe(1)
    expect(api.compositeStatuses.value.get(sessionKey('/b', 'D'))!.busyChildCount).toBe(0)
    // 环：A.parentID=B、B.parentID=A（同目录）→ 不死循环、正常完成（状态表清空防残留）
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
    mockByParent([sess('X', '/p/a')], [
      sess('A', '/p/a', undefined, undefined, 'B'),
      sess('B', '/p/a', undefined, undefined, 'A'),
    ])
    const { api: api2 } = setupTopo(['/p/a'])
    await vi.waitFor(() => expect(api2.topologyComplete.value).toBe(true))
    expect(api2.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!.busyChildCount).toBe(0)
    expect(api2.compositeStatuses.value.get(sessionKey('/p/a', 'B'))!.busyChildCount).toBe(0)
  })

  it('C3：迭代 postorder 复杂度——邻接 get 调用 ≤ 3·(V+E)；大子树不保存后代集合（samples≤3 + overflow）', () => {
    // 计数 Map 子类（不破坏 values()/迭代协议）。
    class CountingMap extends Map<string, Array<{ id: string; parentID: string; directory: string; title?: string }>> {
      getCalls = 0
      get(key: string) {
        this.getCalls += 1
        return super.get(key)
      }
    }
    // 3 层 × 3 节点/层 = 9 节点 6 边（3 棵链 r→r-c→r-g）。
    const adj = new CountingMap()
    const roots: Array<{ key: ReturnType<typeof sessionKey>; sid: string; title: string }> = []
    for (const r of ['r1', 'r2', 'r3']) {
      roots.push({ key: sessionKey('/p', r), sid: r, title: r })
      const child = { id: `${r}-c`, parentID: r, directory: '/p', title: `${r}-c` }
      const grand = { id: `${r}-g`, parentID: `${r}-c`, directory: '/p', title: `${r}-g` }
      adj.set(sessionKey('/p', r), [child])
      adj.set(sessionKey('/p', `${r}-c`), [grand])
    }
    const out = rollupCompositeStatuses(roots, adj, {})
    expect(out.size).toBeGreaterThanOrEqual(9)
    const V = 9
    const E = 6
    expect(adj.getCalls).toBeLessThanOrEqual(3 * (V + E))
    // 大子树：1 根 100 busy 子（samples 截 3 + overflow=97，不保存后代集合）
    const many = Array.from({ length: 100 }, (_, i) => ({ id: `b${i}`, parentID: 'big', directory: '/p', title: `b${i}` }))
    const bigAdj = new Map([[sessionKey('/p', 'big'), many]])
    const raw: Record<string, SessionStatusEntry> = {}
    for (const c of many) raw[c.id] = { type: 'busy' }
    const big = rollupCompositeStatuses([{ key: sessionKey('/p', 'big'), sid: 'big' }], bigAdj, raw)
    const s = big.get(sessionKey('/p', 'big'))!
    expect(s.busyChildCount).toBe(100)
    expect(s.busyChildTitleSamples).toHaveLength(3)
    expect(s.busyChildOverflowCount).toBe(97)
  })

  it('C4：拓扑刷新旧 child 移除；迟到旧 generation 不覆盖新 partial/complete（两组竞态）', async () => {
    // 基线：B(parentID=A) 在拓扑且 busy
    mockByParent([sess('A', '/p/a')], [sess('B', '/p/a', undefined, undefined, 'A')])
    vi.mocked(getSessionStatus).mockResolvedValue({ B: { type: 'busy' } })
    const { api } = setupTopo(['/p/a'])
    await vi.waitFor(() => expect(api.topologyComplete.value).toBe(true))
    expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!.busyChildCount).toBe(1)
    // 第二轮：B 消失 → 移除
    mockByParent([sess('A', '/p/a')], [])
    await api.refresh()
    await vi.waitFor(() => {
      expect(api.topologyComplete.value).toBe(true)
      expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!.busyChildCount).toBe(0)
    })

    // 竞态①：旧完整请求迟到、新请求已提交 partial → 最终 = 新 partial、complete=false
    let resolveOld!: (v: ReturnType<typeof gpage>) => void
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if ((q as { parent?: string } | undefined)?.parent === 'all') {
        return new Promise((resolve) => {
          resolveOld = resolve as typeof resolveOld
        })
      }
      return gpage([sess('A', '/p/a')], null, true)
    })
    void api.refresh() // 旧拓扑轮（挂起）
    await vi.advanceTimersByTimeAsync(0)
    // 新轮：恒 complete:false + cursor → 10 页截断 → partial 提交（含 B）
    let pAll = 0
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if ((q as { parent?: string } | undefined)?.parent === 'all') {
        pAll += 1
        return gpage([sess('B', '/p/a', undefined, undefined, 'A')], 'more', false)
      }
      return gpage([sess('A', '/p/a')], null, true)
    })
    await api.refresh()
    await vi.waitFor(() => expect(pAll).toBe(10)) // 截断轮翻满 TOPOLOGY_PAGE_MAX
    expect(api.topologyComplete.value).toBe(false) // partial 提交，complete=false
    expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!.busyChildCount).toBe(1)
    // 旧轮迟到返回完整快照（不含 B）→ 整轮丢弃，不得覆盖新 partial
    resolveOld(gpage([], null, true))
    await vi.advanceTimersByTimeAsync(20)
    expect(api.topologyComplete.value).toBe(false)
    expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!.busyChildCount).toBe(1)

    // 竞态②：旧截断轮迟到、新轮已提交完整 → 最终 complete=true 且无 OLD
    let resolveStale!: (v: ReturnType<typeof gpage>) => void
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if ((q as { parent?: string } | undefined)?.parent === 'all') {
        return new Promise((resolve) => {
          resolveStale = resolve as typeof resolveStale
        })
      }
      return gpage([sess('A', '/p/a')], null, true)
    })
    void api.refresh()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if ((q as { parent?: string } | undefined)?.parent === 'all') {
        return gpage([sess('B2', '/p/a', undefined, undefined, 'A')], null, true)
      }
      return gpage([sess('A', '/p/a')], null, true)
    })
    await api.refresh()
    await vi.waitFor(() => expect(api.topologyComplete.value).toBe(true))
    resolveStale(gpage([sess('OLD', '/p/a', undefined, undefined, 'A')], 'x', false))
    await vi.advanceTimersByTimeAsync(20)
    expect(api.topologyComplete.value).toBe(true) // 迟到截断轮不改写
    const final = api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!
    expect(final.busyChildTitleSamples).not.toContain('OLD')
  })

  it('C5：页失败重试一次仍失败→partial+incomplete；10 页截断→incomplete；partial 轮已消失 child 移除', async () => {
    // 首轮成功（B、C 均在且 busy）——先 mock 再 setup（冷启动即消费）
    mockByParent([sess('A', '/p/a')], [
      sess('B', '/p/a', undefined, undefined, 'A'),
      sess('C', '/p/a', undefined, undefined, 'A'),
    ])
    vi.mocked(getSessionStatus).mockResolvedValue({ B: { type: 'busy' }, C: { type: 'busy' } })
    const { api } = setupTopo(['/p/a'])
    await vi.waitFor(() => expect(api.topologyComplete.value).toBe(true))
    expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!.busyChildCount).toBe(2)
    // 第二轮：页1（仅 B，complete:false）成功；页2 两连败 → partial 提交，C 移除
    let topoCalls = 0
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if ((q as { parent?: string } | undefined)?.parent === 'all') {
        topoCalls += 1
        if (topoCalls === 1) return gpage([sess('B', '/p/a', undefined, undefined, 'A')], 'c2', false)
        throw new Error('topology 5xx')
      }
      return gpage([sess('A', '/p/a')], null, true)
    })
    await api.refresh()
    await vi.waitFor(() => expect(topoCalls).toBe(3)) // 页1 + 页2 重试两次
    expect(api.topologyComplete.value).toBe(false)
    expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!.busyChildCount).toBe(1)
    expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!.busyChildTitleSamples).toEqual(['B'])

    // 10 页截断：每页 complete:false + cursor → TOPOLOGY_PAGE_MAX=10 后停
    let pages = 0
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if ((q as { parent?: string } | undefined)?.parent === 'all') {
        pages += 1
        return gpage([], `cur-${pages}`, false)
      }
      return gpage([sess('A', '/p/a')], null, true)
    })
    await api.refresh()
    await vi.waitFor(() => expect(pages).toBe(10))
    expect(api.topologyComplete.value).toBe(false) // 截断拓扑不得报完整
  })

  it('C6：busyChildTitleSamples ≤3 + overflow（5 busy → 3 样本/2 溢出）', async () => {
    const mk5 = Array.from({ length: 5 }, (_, i) => sess(`b${i}`, '/p/a', undefined, undefined, 'A'))
    mockByParent([sess('A', '/p/a')], mk5)
    const raw: Record<string, SessionStatusEntry> = {}
    for (let i = 0; i < 5; i++) raw[`b${i}`] = { type: 'busy' }
    vi.mocked(getSessionStatus).mockResolvedValue(raw)
    const { api } = setupTopo(['/p/a'])
    await vi.waitFor(() => expect(api.topologyComplete.value).toBe(true))
    const c = api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!
    expect(c.busyChildCount).toBe(5)
    expect(c.busyChildTitleSamples).toEqual(['b0', 'b1', 'b2'])
    expect(c.busyChildOverflowCount).toBe(2)
  })

  it('C7：rawStatusesBySid 生命周期与竞态（七则）', async () => {
    // ① 有效代全量原子替换（经 composite 观察）；拓扑含 B、C
    mockByParent([sess('A', '/p/a')], [
      sess('B', '/p/a', undefined, undefined, 'A'),
      sess('C', '/p/a', undefined, undefined, 'A'),
    ])
    vi.mocked(getSessionStatus).mockResolvedValue({ B: { type: 'busy' } })
    const { api, favorites } = setupTopo(['/p/a'])
    await vi.waitFor(() => expect(api.topologyComplete.value).toBe(true))
    expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!.busyChildCount).toBe(1)

    // ② authoritative digest 按 sid 写入（directory 缺省不可解析也写入）
    api.onDigest({ sessionID: 'C', status: 'busy' })
    await vi.advanceTimersByTimeAsync(0)
    const afterC = api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!
    expect(afterC.busyChildCount).toBe(2)
    expect(afterC.busyChildTitleSamples).toContain('C')

    // ③ deleted digest 删除 sid
    api.onDigest({ sessionID: 'C', deleted: true })
    await vi.advanceTimersByTimeAsync(0)
    const afterDel = api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!
    expect(afterDel.busyChildCount).toBe(1)
    expect(afterDel.busyChildTitleSamples).not.toContain('C')

    // ⑤ 覆盖竞态：全量 status 在途（快照 B=idle）→ digest 写 B=busy → 迟到全量返回 idle → B 仍 busy
    let resolveStatus!: (v: Record<string, SessionStatusEntry>) => void
    vi.mocked(getSessionStatus).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve as typeof resolveStatus
        }),
    )
    void api.refresh() // 全量 status 挂起（勿 await——Promise.all 不返回）
    await vi.advanceTimersByTimeAsync(0)
    api.onDigest({ sessionID: 'B', directory: '/p/a', status: 'busy' }) // epoch++ 写入 busy
    resolveStatus({ B: { type: 'idle' } }) // 旧全量迟到（epoch 已变 → 整表替换被丢弃）
    await vi.advanceTimersByTimeAsync(20)
    const afterRace = api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))!
    expect(afterRace.busyChildCount).toBe(1) // B 仍 busy，未被旧快照冲掉

    // ⑥ 拓扑 pending → topologyComplete=false（不显示确定 idle）
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if ((q as { parent?: string } | undefined)?.parent === 'all') {
        return new Promise(() => {})
      }
      return gpage([sess('A', '/p/a')], null, true)
    })
    void api.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.topologyComplete.value).toBe(false)

    // ④+⑦ clearData：清空 raw 表与拓扑；清理前迟到的全量响应不回填
    vi.mocked(getSessionStatus).mockReset().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve as typeof resolveStatus
        }),
    )
    vi.mocked(getSessions).mockImplementation(
      () => new Promise(() => {}) as Promise<ReturnType<typeof gpage>>,
    )
    void api.refresh()
    await vi.advanceTimersByTimeAsync(0)
    favorites.value = [] // 触发 clearData（epoch++/topoGen++/清表清索引）
    await vi.advanceTimersByTimeAsync(0)
    expect(api.topologyComplete.value).toBe(false)
    expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))).toBeUndefined()
    resolveStatus({ B: { type: 'busy' } }) // 清理前迟到 → 不得回填
    await vi.advanceTimersByTimeAsync(20)
    expect(api.compositeStatuses.value.get(sessionKey('/p/a', 'A'))).toBeUndefined()
  })
})

/* ---------------- rev-sgpt 门控复审：polling initial-hidden guard ---------------- */

describe('useRecentSessions polling: initial-hidden guard', () => {
  let hidden = false

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(getSessions).mockReset()
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
    hidden = false
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => false,
    })
  })

  it('初始 hidden → 不启动轮询', async () => {
    hidden = true
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { scope } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0) // initial refresh 完成
    vi.mocked(getSessions).mockClear()

    await vi.advanceTimersByTimeAsync(60_000 * 3) // 3 个轮询周期
    expect(getSessions).not.toHaveBeenCalled()
    scope.stop()
  })

  it('初始可见 → 每 60s 触发一次 refresh', async () => {
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { scope } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getSessions).mockClear()

    await vi.advanceTimersByTimeAsync(60_000 + 5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(getSessions).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000 + 5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(getSessions).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('visibilitychange：可见→隐藏停轮询，隐藏→可见恢复', async () => {
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { scope } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getSessions).mockClear()

    // 一轮正常 tick：advance 65s 让 interval + trailing 都触达
    await vi.advanceTimersByTimeAsync(60_000 + 5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(getSessions).toHaveBeenCalledTimes(1)
    vi.mocked(getSessions).mockClear()

    // 切隐藏 → 停轮询
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(60_000 * 2)
    expect(getSessions).not.toHaveBeenCalled()

    // 恢复可见 → 轮询恢复
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))

    await vi.advanceTimersByTimeAsync(60_000 + 5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(getSessions).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  /* ---- Minor（rev-sgpt 终审）：隐藏期 digest 不重建 trailing timer ---- */

  it('隐藏期 digest 到达 → 不重建 trailing timer（隐藏期零请求）', async () => {
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { api, scope } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0) // initial refresh 完成
    vi.mocked(getSessions).mockClear()

    // 切隐藏：停轮询 + 取消在途 trailing（stopPolling）
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))

    // 隐藏期 digest（缺省 changed → scheduleThrottled 全量 fallback 路径）
    api.onDigest({ sessionID: 's1', directory: '/p/a' })
    api.onDigest({ sessionID: 's2', directory: '/p/a' })

    // 5s trailing 窗口早已越过（未修复时 timer 会在此触发）
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getSessions).not.toHaveBeenCalled()
    scope.stop()
  })

  it('恢复可见 → 隐藏期 pending 的 digest 经首个 poll tick 合并补发恰 1 次', async () => {
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { api, scope } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getSessions).mockClear()

    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    api.onDigest({ sessionID: 's1', directory: '/p/a' })
    api.onDigest({ sessionID: 's2', directory: '/p/a' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getSessions).not.toHaveBeenCalled()

    // 恢复可见 → 轮询恢复；首个 poll tick（+60s）排定 trailing（wait=0），
    // 隐藏期多条 pending 合并为一次 refresh（补发后 pendingRefresh 消费清零）
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(60_000 + 5_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(getSessions).toHaveBeenCalledTimes(1)

    // 下一轮 poll tick 前无多余触发（pendingRefresh 已被 refresh 消费）
    await vi.advanceTimersByTimeAsync(30_000)
    expect(getSessions).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('可见期 digest → 5s trailing 照旧（窗口内合并恰一次）', async () => {
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { api, scope } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getSessions).mockClear()

    api.onDigest({ sessionID: 's1', directory: '/p/a' })
    api.onDigest({ sessionID: 's1', directory: '/p/a' })
    await vi.advanceTimersByTimeAsync(4_999) // 窗口内 → 合并不重拉
    expect(getSessions).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1) // t=5000：trailing 一次
    await Promise.resolve()
    await Promise.resolve()
    expect(getSessions).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('scope dispose → interval 清除', async () => {
    vi.mocked(getSessions).mockResolvedValue(page([]))
    const { scope } = setup(['/p/a'])
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getSessions).mockClear()

    scope.stop()
    await vi.advanceTimersByTimeAsync(60_000 * 3)
    expect(getSessions).not.toHaveBeenCalled()
  })
})
