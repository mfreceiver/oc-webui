/**
 * useSessionList 数据流测试：mock @/api/endpoints 全套 + fake timers。
 * 覆盖：冷启动 load、目录切换、search 去抖、digest watermark（F4）、
 * 节流恢复（digest/server.connected/resync 共用 5s 窗口，F3）、
 * 早到帧补偿（F3）、乐观 busy 失败清除（F5）、异目录过滤（F6）、
 * 目录 stale 防护（F7）、错误态与 load 竞态。
 */
import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import {
  getDirectories,
  getSessionStatus,
  getSessionSkeleton,
  getSessions,
  type SessionsQuery,
} from '../api/endpoints'
import type { Page, SessionSkeleton } from '../api/protocol'
import { clearSidDirectoryCache, recordSidDirectory } from './sidDirectoryCache'
import { clearSkeletonFetchCache } from './skeletonFetchCache'
import { useSessionList, type UseSessionListReturn } from './useSessionList'

vi.mock('../api/endpoints', () => ({
  getDirectories: vi.fn(),
  getSessions: vi.fn(),
  getSessionStatus: vi.fn(),
  getSessionSkeleton: vi.fn(),
  isGlobalSessionsMode: vi.fn(() => false),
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
  vi.mocked(getSessionSkeleton).mockReset()
  clearSidDirectoryCache()
  clearSkeletonFetchCache() // 任务 1：共享精拉缓存跨测试隔离
})

afterEach(() => {
  scope?.stop()
  scope = null
  vi.useRealTimers()
})

describe('useSessionList', () => {
  it('load() fetches root sessions + one global status table on creation', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(1)
    const q = vi.mocked(getSessions).mock.calls[0][0] as SessionsQuery
    expect(q.directory).toBeUndefined()
    expect(q.roots).toBe(true)
    expect(q.search).toBeUndefined()
    expect(q.limit).toBe(100)
    expect(getSessionStatus).toHaveBeenCalledWith()
    expect(list.sessions.value).toEqual(PAGE.items)
    expect(list.statuses.value).toEqual({ s1: { type: 'idle' } })
    expect(list.truncated.value).toBe(false)
    expect(list.loading.value).toBe(false)
    expect(list.error.value).toBeNull()
  })

  it('selectDirectory(d) refetches with the new directory', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.selectDirectory('/p2')
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(2)
    const q = vi.mocked(getSessions).mock.calls[1][0] as SessionsQuery
    expect(q.directory).toBe('/p2')
    expect(list.directory.value).toBe('/p2')
    expect(getSessionStatus).toHaveBeenLastCalledWith()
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

  it('F4: identical digest payload twice (e.g. replayed after reconnect) → watermark suppresses the second', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 's1', updatedAt: 42, turn: 1 })
    list.onDigest({ sessionID: 's1', updatedAt: 42, turn: 1 }) // 新帧对象、相同 payload
    expect(list.statuses.value.s1?.turn).toBe(1) // 无重复副作用
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2) // 仅一次节流刷新
  })

  it('F4: out-of-order digest (older updatedAt arriving late) is suppressed', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 's1', updatedAt: 10, turn: 1 })
    list.onDigest({ sessionID: 's1', updatedAt: 5, turn: 3 }) // 回退 → 抑制
    expect(list.statuses.value.s1?.turn).toBe(1) // 旧值不覆盖
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2) // 单次刷新
  })

  it('F4: equal updatedAt with strictly greater messageID advances (watermark tie-break not over-suppressed)', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 's1', updatedAt: 7, messageID: 'm1' })
    list.onDigest({ sessionID: 's1', updatedAt: 7, messageID: 'm2' }) // 前进 → 消费
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2) // 合并为单次刷新，非零次
  })

  it('F5: optimistic busy is dropped when the throttled status refetch fails (badge falls back to unknown)', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 's1', updatedAt: 1, turn: 1 })
    expect(list.statuses.value.s1?.type).toBe('busy')
    vi.mocked(getSessionStatus).mockRejectedValueOnce(new Error('status 500'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2)
    expect(list.statuses.value.s1).toBeUndefined() // 乐观 busy 被清除 → 无徽标
  })

  it('F6: digest carrying a different directory than the explicit selection is ignored', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.selectDirectory('/p1')
    await vi.advanceTimersByTimeAsync(0)
    const statusCalls = vi.mocked(getSessionStatus).mock.calls.length
    list.onDigest({ sessionID: 's1', directory: '/p2', updatedAt: 9, turn: 9 })
    expect(list.statuses.value.s1).toEqual({ type: 'idle' }) // 未标 busy
    await vi.advanceTimersByTimeAsync(10_000)
    expect(vi.mocked(getSessionStatus).mock.calls.length).toBe(statusCalls) // 无重拉
  })

  it('F6: digest without directory (or matching) is processed normally', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.selectDirectory('/p1')
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 's1', updatedAt: 3, turn: 1 }) // 无 directory 字段
    expect(list.statuses.value.s1?.type).toBe('busy')
  })

  it('F3: server.connected → throttled full recovery (directories + sessions + statuses) after the 5s window', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getDirectories).toHaveBeenCalledTimes(1)
    expect(getSessions).toHaveBeenCalledTimes(1)
    list.onResync() // server.connected 欢迎帧
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getSessions).toHaveBeenCalledTimes(1) // 窗口内合并
    await vi.advanceTimersByTimeAsync(1)
    expect(getDirectories).toHaveBeenCalledTimes(2)
    expect(getSessions).toHaveBeenCalledTimes(2)
    expect(getSessionStatus).toHaveBeenCalledTimes(2)
    expect(list.sessions.value).toEqual(PAGE.items) // 幂等恢复
  })

  it('F3: resync upgrades a pending digest recovery to full within the same window (single execution)', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 's1', updatedAt: 1, turn: 1 }) // schedules 'status'
    list.onResync() // upgrades to 'full'
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessions).toHaveBeenCalledTimes(2) // 单次执行（非 3 次）
    expect(getDirectories).toHaveBeenCalledTimes(2)
    expect(getSessionStatus).toHaveBeenCalledTimes(2)
  })

  it('F3: digest arriving before the initial load completes → compensating status refresh after load', async () => {
    let resolveSessions!: (p: Page<SessionSkeleton>) => void
    vi.mocked(getSessions)
      .mockReset()
      .mockImplementationOnce(() => new Promise<Page<SessionSkeleton>>((r) => { resolveSessions = r }))
      .mockResolvedValue(PAGE)
    const list = setup()
    await vi.advanceTimersByTimeAsync(0) // 冷启动 load 挂起（getSessions 未决）
    expect(getSessionStatus).toHaveBeenCalledTimes(1) // Promise.all 内的一次在途
    list.onDigest({ sessionID: 's1', updatedAt: 1, turn: 1 }) // 早到：loaded=false → pendingDigest
    expect(list.statuses.value.s1?.type).toBe('idle') // 无乐观标记（列表未就绪）
    resolveSessions(PAGE)
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionStatus).toHaveBeenCalledTimes(2) // load 完成后的补偿刷新
    // 早到 digest 已推进 watermark：同 payload 重放被抑制
    list.onDigest({ sessionID: 's1', updatedAt: 1, turn: 1 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2)
  })

  it('F5: digest arriving during a directory-switch window is buffered, then replayed + compensated after the new list lands', async () => {
    // 目录切换 load 挂起：新目录会话 ns 不在旧列表（s1/s2）里
    let resolveSecond!: (p: Page<SessionSkeleton>) => void
    vi.mocked(getSessions)
      .mockReset()
      .mockResolvedValueOnce(PAGE)
      .mockImplementationOnce(() => new Promise<Page<SessionSkeleton>>((r) => { resolveSecond = r }))
    vi.mocked(getSessionStatus)
      .mockReset()
      .mockResolvedValueOnce({ s1: { type: 'idle' } }) // 初始 load 内的 status
      .mockResolvedValueOnce({ s1: { type: 'idle' } }) // load#2 内的 status（目录已切 /p2，权威表仍可为旧值）
      .mockResolvedValueOnce({ ns: { type: 'busy', turn: 1 } }) // 落地后的补偿刷新（权威确认）
      .mockResolvedValue({ s1: { type: 'idle' } })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0) // 初始列表落地（s1/s2）
    expect(getSessionStatus).toHaveBeenCalledTimes(1)

    list.selectDirectory('/p2') // load#2 挂起 → 加载窗口开启
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionStatus).toHaveBeenCalledTimes(2) // load#2 内的 status 先行
    expect(list.statuses.value).toEqual({ s1: { type: 'idle' } })

    // 新目录会话的 digest 早到：窗口期零副作用（无乐观 busy——旧列表代次）
    list.onDigest({ sessionID: 'ns', directory: '/p2', updatedAt: 5, turn: 1 })
    expect(list.statuses.value.ns).toBeUndefined()
    expect(getSessionStatus).toHaveBeenCalledTimes(2)

    resolveSecond({ ...PAGE, items: [{ id: 'ns', directory: '/p2' }], complete: true })
    await vi.advanceTimersByTimeAsync(0)
    // 新列表落地：digest 重放（乐观 busy）+ 立刻补偿一次 status 刷新（不等 5s 节流窗）
    expect(list.sessions.value.map((s) => s.id)).toEqual(['ns'])
    expect(getSessionStatus).toHaveBeenCalledTimes(3)
    expect(vi.mocked(getSessionStatus).mock.calls[2]).toEqual([])
    expect(list.statuses.value.ns).toEqual({ type: 'busy', turn: 1 }) // 权威表确认
    // 窗口期已推进 watermark：同 payload 重放被抑制（不再触发任何刷新）
    list.onDigest({ sessionID: 'ns', directory: '/p2', updatedAt: 5, turn: 1 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(3)
  })

  it('F5: digest arriving during a search-reload window is buffered and replayed after the debounced reload lands', async () => {
    let resolveSecond!: (p: Page<SessionSkeleton>) => void
    vi.mocked(getSessions)
      .mockReset()
      .mockResolvedValueOnce(PAGE)
      .mockImplementationOnce(() => new Promise<Page<SessionSkeleton>>((r) => { resolveSecond = r }))
    vi.mocked(getSessionStatus)
      .mockReset()
      .mockResolvedValueOnce({ s1: { type: 'idle' } }) // 初始 load 内的 status
      .mockResolvedValueOnce({ s1: { type: 'idle' } }) // 重载窗口内的 status
      .mockResolvedValueOnce({ s1: { type: 'busy', turn: 3 } }) // 落地后的补偿刷新
      .mockResolvedValue({ s1: { type: 'idle' } })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionStatus).toHaveBeenCalledTimes(1)

    list.search.value = 'oc'
    await vi.advanceTimersByTimeAsync(299)
    expect(getSessions).toHaveBeenCalledTimes(1) // 去抖未到期
    await vi.advanceTimersByTimeAsync(1)
    expect(getSessions).toHaveBeenCalledTimes(2) // 重载 load#2 挂起中
    expect(getSessionStatus).toHaveBeenCalledTimes(2)

    // 重载窗口期 digest：零副作用（s1 虽在两代列表中，窗口期不做成员判定）
    list.onDigest({ sessionID: 's1', updatedAt: 99, turn: 3 })
    expect(list.statuses.value.s1).toEqual({ type: 'idle' }) // 未被乐观标 busy

    resolveSecond({ ...PAGE, complete: true })
    await vi.advanceTimersByTimeAsync(0)
    // 落地后重放：乐观 busy + 立刻补偿刷新（第 3 次，无须等 5s）
    expect(getSessionStatus).toHaveBeenCalledTimes(3)
    expect(list.statuses.value.s1).toEqual({ type: 'busy', turn: 3 })
    // watermark 已在重放时推进：同 payload 重放抑制
    list.onDigest({ sessionID: 's1', updatedAt: 99, turn: 3 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(3)
  })

  it('rev-F3: digest for a session outside a truncated list does not consume its watermark; the same digest still fires once listed', async () => {
    vi.mocked(getSessions)
      .mockReset()
      .mockResolvedValueOnce({ ...PAGE, items: [PAGE.items[0]!], complete: false }) // 截断：s2 在页外
      .mockResolvedValue({ ...PAGE, complete: true }) // 后续刷新：s1+s2 全量
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.truncated.value).toBe(true)
    expect(getSessionStatus).toHaveBeenCalledTimes(1)

    // 页外会话 digest：非成员 → 完全忽略（watermark 不被消耗——rev 复审关键点）
    list.onDigest({ sessionID: 's2', directory: '/p1', updatedAt: 5, turn: 1 })
    expect(list.statuses.value.s2).toBeUndefined()

    // 同目录列表刷新把 s2 纳入
    await list.load()
    expect(list.sessions.value.map((s) => s.id)).toEqual(['s1', 's2'])

    // 相同 digest 重放：s2 已是成员 → watermark 首次推进 → 乐观 busy + 节流刷新
    list.onDigest({ sessionID: 's2', directory: '/p1', updatedAt: 5, turn: 1 })
    expect(list.statuses.value.s2).toEqual({ type: 'busy', turn: 1 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(3) // 初始 + load 内 + 节流刷新
  })

  it('rev-F3: pendingDigests replay for a sid absent from the new list leaves its watermark unconsumed; fires after a later reload lists it', async () => {
    let resolveSecond!: (p: Page<SessionSkeleton>) => void
    vi.mocked(getSessions)
      .mockReset()
      .mockResolvedValueOnce(PAGE) // 初始落地（旧目录视图）
      .mockImplementationOnce(() => new Promise<Page<SessionSkeleton>>((r) => { resolveSecond = r }))
      .mockResolvedValue({
        ...PAGE,
        items: [...PAGE.items, { id: 'sX', directory: '/pB', title: '会话 X' }],
        complete: true,
      }) // 后续手动 load：sX 纳入
    vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionStatus).toHaveBeenCalledTimes(1)

    list.selectDirectory('/pB') // 切目录 → load#2 挂起，F5 加载窗口开启
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionStatus).toHaveBeenCalledTimes(2)

    // 窗口期 digest：sX 不在即将落地的新列表里 → 进 pendingDigests（!ready）
    list.onDigest({ sessionID: 'sX', directory: '/pB', updatedAt: 5, turn: 1 })
    expect(list.statuses.value.sX).toBeUndefined()

    resolveSecond({ ...PAGE, items: [PAGE.items[0]!], complete: true }) // 落地 [s1]，无 sX
    await vi.advanceTimersByTimeAsync(0)
    // F5 重放路径同语义（先成员判定后 watermark）：sX 非成员 → 零副作用，
    // watermark 未被消耗（若旧顺序在此消耗，下方重放将被误抑制）
    expect(list.statuses.value.sX).toBeUndefined()
    expect(getSessionStatus).toHaveBeenCalledTimes(3) // digests.length>0 → 补偿刷新仍发生

    // 后续同目录刷新把 sX 纳入 → 相同 digest 仍能触发（watermark 首次推进）
    await list.load()
    expect(list.sessions.value.some((s) => s.id === 'sX')).toBe(true)
    list.onDigest({ sessionID: 'sX', directory: '/pB', updatedAt: 5, turn: 1 })
    expect(list.statuses.value.sX).toEqual({ type: 'busy', turn: 1 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(5) // 初始 + 切目录 load 内 + 补偿 + 手动 load 内 + 节流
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
      .mockResolvedValue({ ...PAGE, items: [{ id: 'new', directory: '/p2' }], complete: true })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0) // 初始 load#1 挂起
    list.selectDirectory('/p2') // 触发 load#2（getSessions 立即返回）
    await vi.advanceTimersByTimeAsync(0) // flush load#2 完成
    expect(list.sessions.value.map((s) => s.id)).toEqual(['new'])
    resolveFirst({ ...PAGE, items: [{ id: 'stale', directory: '/p1' }] }) // 旧响应晚到
    await vi.advanceTimersByTimeAsync(0)
    expect(list.sessions.value.map((s) => s.id)).toEqual(['new']) // 被 seq 丢弃
  })

  it('F7: stale loadDirectories response (older call resolving late) does not overwrite the newer one', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.directories.value).toEqual([]) // beforeEach 默认空
    let resolveSlow!: (d: { directory: string }[]) => void
    vi.mocked(getDirectories)
      .mockReset()
      .mockImplementationOnce(
        () => new Promise<{ directory: string }[]>((r) => { resolveSlow = r }),
      )
      .mockResolvedValueOnce([{ directory: '/fast' }])
    void list.loadDirectories() // 慢调用（挂起）
    await list.loadDirectories() // 快调用立即完成
    expect(list.directories.value).toEqual([{ directory: '/fast' }])
    resolveSlow([{ directory: '/slow-stale' }]) // 旧响应晚到
    await vi.advanceTimersByTimeAsync(0)
    expect(list.directories.value).toEqual([{ directory: '/fast' }]) // 未被旧响应覆盖
  })
})

describe('useSessionList digest changed 定向发现', () => {
  it('新 sid 入列且不等待 resync', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue({
      id: 'new',
      directory: '/p1',
      title: '新会话',
      time: { updated: '2026-08-18T02:00:00Z' },
    })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 'new', directory: '/p1', changed: ['new'], updatedAt: 1 })
    await vi.advanceTimersByTimeAsync(0)

    expect(getSessionSkeleton).toHaveBeenCalledWith('new', { directory: '/p1' })
    expect(list.sessions.value.some((s) => s.id === 'new')).toBe(true)
  })

  it('已成员 sid upsert skeleton，标题和更新时间即时刷新', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue({
      id: 's1',
      directory: '/p1',
      title: '更新后的标题',
      time: { updated: '2026-08-18T03:00:00Z' },
    })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 2 })
    await vi.advanceTimersByTimeAsync(0)

    expect(list.sessions.value.find((s) => s.id === 's1')).toEqual({
      id: 's1',
      directory: '/p1',
      title: '更新后的标题',
      time: { updated: '2026-08-18T03:00:00Z' },
    })
  })

  it('已成员 sid 返回 404 时移除', async () => {
    vi.mocked(getSessionSkeleton).mockRejectedValue(
      new ApiError({ code: 'not_found', message: 'missing', httpStatus: 404 }),
    )
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 3 })
    await vi.advanceTimersByTimeAsync(0)

    expect(list.sessions.value.some((s) => s.id === 's1')).toBe(false)
  })

  it('非成员 sid 返回 200 时入列', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue({ id: 'ghost', directory: '/p1', title: '发现' })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 'ghost', directory: '/p1', changed: ['ghost'], updatedAt: 4 })
    await vi.advanceTimersByTimeAsync(0)

    expect(list.sessions.value.some((s) => s.id === 'ghost')).toBe(true)
  })

  it('非成员 sid 返回 404 时无副作用', async () => {
    vi.mocked(getSessionSkeleton).mockRejectedValue(
      new ApiError({ code: 'not_found', message: 'missing', httpStatus: 404 }),
    )
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 'ghost', directory: '/p1', changed: ['ghost'], updatedAt: 5 })
    await vi.advanceTimersByTimeAsync(0)

    expect(list.sessions.value).toEqual(PAGE.items)
  })

  it('skeleton 返回不同 directory 时移组', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue({ id: 's1', directory: '/p2', title: '移组' })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 6 })
    await vi.advanceTimersByTimeAsync(0)

    expect(list.sessions.value.some((s) => s.id === 's1')).toBe(false)
  })

  it('单 sid 精拉失败不影响其它 sid 落地', async () => {
    vi.mocked(getSessionSkeleton).mockImplementation(async (sid) => {
      if (sid === 'bad') throw new Error('单 sid 失败')
      return { id: 'good', directory: '/p1', title: '正常落地' }
    })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 'frame', directory: '/p1', changed: ['bad', 'good'], updatedAt: 7 })
    await vi.advanceTimersByTimeAsync(0)

    expect(list.sessions.value.some((s) => s.id === 'good')).toBe(true)
    expect(list.sessions.value.some((s) => s.id === 'bad')).toBe(false)
  })

  it('去重后超过 20 个 sid 时退化为全量 load，不发 per-sid 精拉', async () => {
    const changed = Array.from({ length: 21 }, (_, i) => `s${i}`)
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 'frame', directory: '/p1', changed, updatedAt: 8 })
    await vi.advanceTimersByTimeAsync(0)

    expect(getSessionSkeleton).not.toHaveBeenCalled()
    expect(getSessions).toHaveBeenCalledTimes(2)
  })

  it('digest 缺 directory 且任一 sid 无缓存时回退全量 load', async () => {
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 'uncached', changed: ['uncached'], updatedAt: 9 })
    await vi.advanceTimersByTimeAsync(0)

    expect(getSessionSkeleton).not.toHaveBeenCalled()
    expect(getSessions).toHaveBeenCalledTimes(2)
  })

  it('digest 缺 directory 但缓存命中时按缓存目录精拉', async () => {
    recordSidDirectory('cached', '/p1')
    vi.mocked(getSessionSkeleton).mockResolvedValue({ id: 'cached', directory: '/p1', title: '缓存命中' })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 'cached', changed: ['cached'], updatedAt: 10 })
    await vi.advanceTimersByTimeAsync(0)

    expect(getSessionSkeleton).toHaveBeenCalledWith('cached', { directory: '/p1' })
    expect(getSessions).toHaveBeenCalledTimes(1)
  })

  it('changed 内重复 sid 只触发一次 getSessionSkeleton', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue({ id: 'dup', directory: '/p1', title: '去重' })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 'dup', directory: '/p1', changed: ['dup', 'dup'], updatedAt: 11 })
    await vi.advanceTimersByTimeAsync(0)

    expect(getSessionSkeleton).toHaveBeenCalledTimes(1)
  })

  it('精拉在途时切换目录，旧结果不落地', async () => {
    let resolveSkeleton!: (s: SessionSkeleton) => void
    vi.mocked(getSessionSkeleton).mockImplementation(
      () => new Promise<SessionSkeleton>((resolve) => { resolveSkeleton = resolve }),
    )
    vi.mocked(getSessions)
      .mockReset()
      .mockResolvedValueOnce(PAGE)
      .mockResolvedValueOnce({
        ...PAGE,
        items: [{ id: 'p2', directory: '/p2', title: '新目录' }],
      })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 12 })
    expect(getSessionSkeleton).toHaveBeenCalledTimes(1)
    list.selectDirectory('/p2')
    await vi.advanceTimersByTimeAsync(0)

    resolveSkeleton({ id: 's1', directory: '/p1', title: '过期结果' })
    await vi.advanceTimersByTimeAsync(0)

    expect(list.sessions.value).toEqual([{ id: 'p2', directory: '/p2', title: '新目录' }])
  })

  it('同 sid 连续 changed 在 TTL 内合并为单请求；TTL 过期后新精拉正常落地（任务 1 去重层）', async () => {
    let resolveSkeleton!: (s: SessionSkeleton) => void
    vi.mocked(getSessionSkeleton).mockImplementation(
      () => new Promise<SessionSkeleton>((resolve) => { resolveSkeleton = resolve }),
    )
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 20 })
    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 21 })
    expect(getSessionSkeleton).toHaveBeenCalledTimes(1) // 在途合并，无第二次打网

    resolveSkeleton({ id: 's1', directory: '/p1', title: '首查结果', time: { updated: '2026-08-18T04:00:00Z' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(list.sessions.value.find((s) => s.id === 's1')?.title).toBe('首查结果')

    // TTL 过期（成功后 1s）→ 新 digest 触发真实第二次精拉，结果照常覆盖
    vi.mocked(getSessionSkeleton).mockImplementationOnce(async () => ({
      id: 's1',
      directory: '/p1',
      title: '二次精拉',
      time: { updated: '2026-08-18T05:00:00Z' },
    }))
    await vi.advanceTimersByTimeAsync(1_000)
    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 22 })
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionSkeleton).toHaveBeenCalledTimes(2)
    expect(list.sessions.value.find((s) => s.id === 's1')?.title).toBe('二次精拉')
  })

  it('TTL 内重复 digest 命中缓存不重打网；TTL 过期后旧精拉 404 定点移除', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValue({
      id: 's1',
      directory: '/p1',
      title: '仍存在',
    })
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 22 })
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 23 })
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionSkeleton).toHaveBeenCalledTimes(1) // TTL 命中
    expect(list.sessions.value.find((s) => s.id === 's1')?.title).toBe('仍存在')

    // TTL 过期后新精拉 404 → 定点移除（缓存不复活条目）
    vi.mocked(getSessionSkeleton).mockRejectedValueOnce(
      new ApiError({ code: 'not_found', message: 'missing', httpStatus: 404 }),
    )
    await vi.advanceTimersByTimeAsync(1_000)
    list.onDigest({ sessionID: 's1', directory: '/p1', changed: ['s1'], updatedAt: 24 })
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionSkeleton).toHaveBeenCalledTimes(2)
    expect(list.sessions.value.some((s) => s.id === 's1')).toBe(false)
  })
})

/* ---------------- B5b-1 v4 全局列表形态（parent=none + cursor + 客户端过滤） ---------------- */

import { isGlobalSessionsMode } from '../api/endpoints'

function v4page(items: SessionSkeleton[], nextCursor: string | null, complete: boolean) {
  return { items, nextCursor, complete }
}

function s(id: string, dir: string, updated: string): SessionSkeleton {
  return { id, title: id, directory: dir, time: { updated } }
}

describe('useSessionList v4 全局形态（B5b-1）', () => {
  beforeEach(() => {
    vi.mocked(isGlobalSessionsMode).mockReturnValue(true)
  })
  afterEach(() => {
    vi.mocked(isGlobalSessionsMode).mockReturnValue(false)
  })

  it('v4 模式：getSessions parent=none + limit=500（无 directory/roots）+ 客户端 directory 过滤', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      v4page(
        [
          s('a1', '/p1', '2026-08-16T00:00:00Z'),
          s('b1', '/p2', '2026-08-17T00:00:00Z'), // 异目录：过滤掉
          s('a2', '/p1/', '2026-08-15T00:00:00Z'), // normalize 等价（尾斜杠）→ 保留
        ],
        null,
        true,
      ),
    )
    const list = setup()
    await vi.advanceTimersByTimeAsync(0) // 冷启动（directory=null 全局视图）
    vi.mocked(getSessions).mockClear()
    list.selectDirectory('/p1')
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(1)
    const q = vi.mocked(getSessions).mock.calls[0][0] as SessionsQuery
    expect(q.parent).toBe('none')
    expect(q.limit).toBe(500)
    expect(q.directory).toBeUndefined() // v4 绝不携带 directory
    expect(q.roots).toBeUndefined() // parent=none 承接 roots 语义
    expect(list.sessions.value.map((x) => x.id)).toEqual(['a1', 'a2'])
    expect(list.truncated.value).toBe(false)
  })

  it('v4 翻页：第一页无目标目录条目 → cursor 续页到精确终点；跨页去重 + desc 排序', async () => {
    vi.mocked(getSessions).mockResolvedValue(v4page([], null, true)) // 冷启动空集
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getSessions).mockClear()
    vi.mocked(getSessions)
      .mockResolvedValueOnce(v4page([s('x1', '/other', '2026-08-14T00:00:00Z')], 'cur-2', false))
      .mockResolvedValueOnce(
        v4page(
          [s('a2', '/p1', '2026-08-15T00:00:00Z'), s('a1', '/p1', '2026-08-16T00:00:00Z'), s('a1', '/p1', '2026-08-16T00:00:00Z')],
          null,
          true,
        ),
      )
    list.selectDirectory('/p1')
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(2)
    expect((vi.mocked(getSessions).mock.calls[1][0] as SessionsQuery).cursor).toBe('cur-2')
    expect(list.sessions.value.map((x) => x.id)).toEqual(['a1', 'a2']) // 去重 + desc
    expect(list.truncated.value).toBe(false)
  })

  it('v4 5 页硬上限：未 complete → truncated 披露（视图可能不完整）', async () => {
    vi.mocked(getSessions).mockResolvedValue(
      v4page([s('a1', '/p1', '2026-08-16T00:00:00Z')], 'c', false),
    )
    const list = setup()
    await vi.advanceTimersByTimeAsync(0) // 冷启动批次（5 页）
    vi.mocked(getSessions).mockClear()
    list.selectDirectory('/p1')
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(5) // /p1 批次同样 5 页上限
    expect(list.sessions.value.map((x) => x.id)).toEqual(['a1'])
    expect(list.truncated.value).toBe(true)
  })

  it('v4 search 透传服务端（§4.1 标题字面子串）+ 客户端目录过滤叠加', async () => {
    vi.mocked(getSessions).mockResolvedValue(v4page([], null, true))
    const list = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getSessions).mockClear()
    list.selectDirectory('/p1')
    await vi.advanceTimersByTimeAsync(0)
    list.search.value = '重构'
    await vi.advanceTimersByTimeAsync(300)
    expect(getSessions).toHaveBeenCalledTimes(2)
    const q = vi.mocked(getSessions).mock.calls[1][0] as SessionsQuery
    expect(q.search).toBe('重构')
    expect(q.parent).toBe('none')
  })

  it('legacy 回退（isGlobalSessionsMode=false）→ directory 形态不变（§5.3 断言②互斥）', async () => {
    vi.mocked(isGlobalSessionsMode).mockReturnValue(false)
    const list = setup()
    await vi.advanceTimersByTimeAsync(0) // 冷启动（legacy：directory=null）
    vi.mocked(getSessions).mockClear()
    list.selectDirectory('/p1')
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessions).toHaveBeenCalledTimes(1)
    const q = vi.mocked(getSessions).mock.calls[0][0] as SessionsQuery
    expect(q.directory).toBe('/p1')
    expect(q.roots).toBe(true)
    expect(q.parent).toBeUndefined() // 零全局请求
  })
})

describe('useSessionList F4（rev-sgpt B5b 终审：directoriesState 权威状态）', () => {
  it('三态转移：创建即 pending（在途）→ 成功 loaded；再拉失败 → failed（seq 守卫）', async () => {
    // 在途：挂起 promise 未结算 → pending。
    let resolveDirs: (v: { directory: string; activeRootSessionCount: number }[]) => void = () => {}
    vi.mocked(getDirectories).mockReturnValue(
      new Promise((r) => {
        resolveDirs = r
      }),
    )
    const api = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.directoriesState.value).toBe('pending')

    resolveDirs([{ directory: '/p/x', activeRootSessionCount: 1 }])
    await vi.advanceTimersByTimeAsync(0)
    expect(api.directories.value).toEqual([{ directory: '/p/x', activeRootSessionCount: 1 }])
    expect(api.directoriesState.value).toBe('loaded')

    // 失败：显式 failed（directories 保留旧值，但权威性已失——空组判定回退 unknown）。
    vi.mocked(getDirectories).mockRejectedValue(new Error('boom'))
    await api.loadDirectories()
    expect(api.directoriesState.value).toBe('failed')
    expect(api.directories.value).toEqual([{ directory: '/p/x', activeRootSessionCount: 1 }])

    // 恢复：重试成功 → 回到 loaded。
    vi.mocked(getDirectories).mockResolvedValue([{ directory: '/p/y', activeRootSessionCount: 0 }])
    await api.loadDirectories()
    expect(api.directoriesState.value).toBe('loaded')
    expect(api.directories.value).toEqual([{ directory: '/p/y', activeRootSessionCount: 0 }])
  })

  it('冷启动即失败：directories 空数组 + state=failed（不与「成功空表」混淆）', async () => {
    vi.mocked(getDirectories).mockRejectedValue(
      new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/directories', httpStatus: 0 }),
    )
    const api = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.directories.value).toEqual([])
    expect(api.directoriesState.value).toBe('failed')
  })
})
