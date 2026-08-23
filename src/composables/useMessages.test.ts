/**
 * useMessages 单测（rev-sgpt 终审后语义）：
 *  - 骨架/分页：limit=50、before 游标前插、去重、游标尽；
 *  - 展开：full 替换、expanded 防重、在途防重、失败独立错误 + 重试（R4）、
 *    F2 fail-closed（无 directory 拒绝请求）；
 *  - digest：节流合并、他会话忽略、只刷新首页（已展开不回退——追加语义）；
 *  - resync（F1 权威冷启动恢复，契约 v2-contract.md:295-301,411-420）：
 *    锚点 drain 覆盖深页、已删消息消失、已展开 full 重验证取新内容、
 *    页数上限封顶不悬挂、与 digest 共窗合并、初始失败升级 loadInitial；
 *  - P1 since 差分（slimapi 4.11.0）：token Map 落库/滚动/逐出、
 *    fetchDelta 形状分叉（增量/reset/畸形/400/网络失败）、applyIncremental
 *    upsert+removed、触发矩阵（revision 分发/差分优先/在途合并尾随）、
 *    Phase C fallbackTick 三态分发 + 回归锁（盲轮询已删）。
 * fake timers：节流窗口 5s；每测 afterEach 恢复真实定时器 + unstub。
 */
import { effectScope, ref, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import { getMessageFull, getMessages } from '../api/endpoints'
import type { DigestPayload, MessageSkeleton, MessagesPage, Page } from '../api/protocol'
import { clearSyncTokens, useMessages, type UseMessagesOptions, type UseMessagesReturn } from './useMessages'

vi.mock('../api/endpoints', () => ({
  getMessages: vi.fn(),
  getMessageFull: vi.fn(),
}))

function textMsg(id: string, text: string, role = 'user'): MessageSkeleton {
  return {
    info: { id, role, time: { updated: '2026-08-16T00:00:00Z' } },
    parts: [{ type: 'text', text }],
  }
}

/** thin placeholder 骨架（无 renderable part，sidecar skeleton.py:448-452 形态）。 */
function placeholderMsg(id: string, role = 'assistant'): MessageSkeleton {
  return {
    info: { id, role, time: { updated: '2026-08-16T00:00:00Z' } },
    parts: [{ id: `thin_placeholder_${id}`, messageID: id }],
  }
}

function pageOf(items: MessageSkeleton[], nextCursor: string | null = null): Page<MessageSkeleton> {
  return { items, nextCursor, complete: nextCursor === null }
}

/** 全量形状（MessagesPage；nextSince 恒有——slimapi 4.11.0 全量响应）。 */
function fullPage(items: MessageSkeleton[], nextSince: string, nextCursor: string | null = null): MessagesPage {
  return { items, nextCursor, complete: nextCursor === null, nextSince }
}

/** 增量形状（removed 键在即增量——哪怕空数组；nextCursor 差分恒缺席）。 */
function deltaPage(items: MessageSkeleton[], removed: string[], nextSince?: string): MessagesPage {
  const p: MessagesPage = { items, nextCursor: null, complete: true, removed }
  if (nextSince !== undefined) p.nextSince = nextSince
  return p
}

function digestOf(sessionID: string): DigestPayload {
  return { sessionID }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function ids(list: UseMessagesReturn): string[] {
  return list.messages.value.map((m) => (typeof m.info?.id === 'string' ? m.info.id : ''))
}

function firstText(list: UseMessagesReturn, mid: string): string | undefined {
  const m = list.messages.value.find((x) => x.info?.id === mid)
  const part = m?.parts.find((p) => typeof p.text === 'string')
  return part !== undefined && typeof part.text === 'string' ? part.text : undefined
}

let scope: ReturnType<typeof effectScope> | null = null

function setup(
  sid = 'sess-1',
  directory = '/work',
  serverMerge = false,
): { sidRef: Ref<string>; list: UseMessagesReturn } {
  scope = effectScope()
  const sidRef = ref(sid)
  const dirRef = ref(directory)
  const list = scope.run(() => useMessages(sidRef, { directory: dirRef, serverMerge }))!
  return { sidRef, list }
}

beforeEach(() => {
  vi.useFakeTimers()
  clearSyncTokens() // P1：token Map 是模块级，跨测试必须清（防串扰）
  vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '你好')]))
  vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m1', '全文'))
})

afterEach(() => {
  scope?.stop()
  scope = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useMessages 骨架与分页', () => {
  it('serverMerge=true：首屏、翻页与刷新统一带 mode=merged', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null))
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二新')], null))
    const { list } = setup('sess-1', '/work', true)
    await vi.advanceTimersByTimeAsync(0)

    expect(getMessages).toHaveBeenNthCalledWith(1, 'sess-1', {
      limit: 100, // 首开分页：loadInitial 首屏（INITIAL_LIMIT）
      directory: '/work',
      mode: 'merged',
    })
    await list.loadMore()
    expect(getMessages).toHaveBeenNthCalledWith(2, 'sess-1', {
      before: 'cur-1',
      limit: 50,
      directory: '/work',
      mode: 'merged',
    })
    await list.refresh()
    expect(getMessages).toHaveBeenNthCalledWith(3, 'sess-1', {
      limit: 50,
      directory: '/work',
      mode: 'merged',
    })
  })

  it('serverMerge=false：请求 query 不带 mode', async () => {
    setup()
    await vi.advanceTimersByTimeAsync(0)

    expect(getMessages).toHaveBeenCalledWith('sess-1', { limit: 100, directory: '/work' }) // 首开分页：首屏 100
    expect(vi.mocked(getMessages).mock.calls[0]?.[1]).not.toHaveProperty('mode')
  })

  it('首屏 merged 失败后只回退一次 skeleton，成功结果正常落地', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('merged unavailable'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', 'skeleton fallback')]))
    const { list } = setup('sess-1', '/work', true)
    await vi.advanceTimersByTimeAsync(0)

    expect(getMessages).toHaveBeenNthCalledWith(1, 'sess-1', {
      limit: 100, // loadInitial 首屏（merged 乐观请求同 100）
      directory: '/work',
      mode: 'merged',
    })
    expect(getMessages).toHaveBeenNthCalledWith(2, 'sess-1', {
      limit: 100, // skeleton 回退同属首屏（INITIAL_LIMIT）
      directory: '/work',
    })
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(ids(list)).toEqual(['m1'])
    expect(list.error.value).toBeNull()
  })

  it('首屏 merged 与 skeleton 回退都失败时保持初始错误语义', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('merged unavailable'))
      .mockRejectedValueOnce(new Error('skeleton unavailable'))
    const { list } = setup('sess-1', '/work', true)
    await vi.advanceTimersByTimeAsync(0)

    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(list.error.value).toBe('skeleton unavailable')
    expect(list.messages.value).toEqual([])
  })

  it('skeleton 回退成功后，后续 refresh 仍乐观重试 merged', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('merged unavailable'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', 'skeleton fallback')]))
      .mockResolvedValueOnce(pageOf([textMsg('m1', 'merged refresh')]))
    const { list } = setup('sess-1', '/work', true)
    await vi.advanceTimersByTimeAsync(0)

    await list.refresh()
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      mode: 'merged',
    })
    expect(firstText(list, 'm1')).toBe('merged refresh')
  })

  it('会话切换发生在 skeleton 回退窗口内时，旧回退响应按代次丢弃', async () => {
    let releaseFallback!: (page: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('merged unavailable'))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseFallback = resolve)),
      )
      .mockResolvedValueOnce(pageOf([textMsg('new', 'new session')]))
    const { sidRef, list } = setup('sess-1', '/work', true)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    sidRef.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['new'])
    expect(getMessages).toHaveBeenNthCalledWith(3, 'sess-2', {
      limit: 100, // 切换会话首页同为首屏 loadInitial
      directory: '/work',
      mode: 'merged',
    })

    releaseFallback(pageOf([textMsg('stale', 'stale fallback')]))
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['new'])
  })

  it('loadInitial 拉取最新一页（limit=100）并按游标推导 hasMore', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '你好')], 'cur-1'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledWith('sess-1', { limit: 100, directory: '/work' }) // 首开分页：首屏
    expect(ids(list)).toEqual(['m1'])
    expect(list.hasMore.value).toBe(true)
    expect(list.loading.value).toBe(false)
  })

  it('directory 经 opts 透传到 list/full 请求；expandMessage 显式参数优先', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', 'x')]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m1', '全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledWith('sess-1', { limit: 100, directory: '/work' }) // 首开分页：首屏 100
    await list.expandMessage('m1')
    expect(getMessageFull).toHaveBeenCalledWith('sess-1', 'm1', '/work')
    await list.expandMessage('m9', '/explicit')
    expect(getMessageFull).toHaveBeenCalledWith('sess-1', 'm9', '/explicit')
  })

  it('loadMore 用 before 游标翻更旧一页并前插；游标尽后 hasMore=false', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m3', '三')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一'), textMsg('m2', '二')], null))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore()
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      before: 'cur-1',
      limit: 50,
      directory: '/work',
    })
    expect(ids(list)).toEqual(['m1', 'm2', 'm3']) // 视觉旧→新，新在底
    expect(list.hasMore.value).toBe(false)
    await list.loadMore() // 游标尽 → no-op
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('loadMore 去重边界重叠消息（不重复渲染）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二'), textMsg('m3', '三')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一'), textMsg('m2', '二')], null)) // m2 重叠
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore()
    expect(ids(list)).toEqual(['m1', 'm2', 'm3'])
  })

  it('loadInitial 在途时防重入', async () => {
    let release!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((resolve) => (release = resolve)))
    const { list } = setup()
    const second = list.loadInitial() // 冷启动在途 → 立即返回
    await vi.advanceTimersByTimeAsync(0)
    release(pageOf([textMsg('m1', '一')]))
    await second
    expect(getMessages).toHaveBeenCalledTimes(1)
  })

  it('loadMore 在途时防重入', async () => {
    let release!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二')], 'cur-1'))
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((resolve) => (release = resolve)))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const p = list.loadMore()
    await list.loadMore() // 在途 → no-op
    release(pageOf([textMsg('m1', '一')], null))
    await p
    expect(getMessages).toHaveBeenCalledTimes(2)
  })
})

describe('useMessages 展开（R4 + F2）', () => {
  it('expandMessage 用 full 替换 skeleton 并记入 expanded；重复调用防重', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([placeholderMsg('m2'), textMsg('m3', '三')]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m2', 'm2 全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.expandMessage('m2')
    expect(getMessageFull).toHaveBeenCalledWith('sess-1', 'm2', '/work')
    expect(firstText(list, 'm2')).toBe('m2 全文')
    expect(list.expanded.value.has('m2')).toBe(true)
    await list.expandMessage('m2') // 防重
    expect(getMessageFull).toHaveBeenCalledTimes(1)
  })

  it('expandMessage 在途时防重入', async () => {
    let release!: (m: MessageSkeleton) => void
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([placeholderMsg('m2')]))
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((resolve) => (release = resolve)))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const p = list.expandMessage('m2')
    await list.expandMessage('m2') // 在途 → no-op
    release(textMsg('m2', '全文'))
    await p
    expect(getMessageFull).toHaveBeenCalledTimes(1)
  })

  it('展开失败 → 该消息独立错误 + 回退未展开态；重试成功替换（R4）', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([placeholderMsg('m2')]))
    vi.mocked(getMessageFull)
      .mockReset()
      .mockRejectedValueOnce(new Error('full 503'))
      .mockResolvedValueOnce(textMsg('m2', '重试后全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.expandMessage('m2')
    expect(list.expandErrors.value['m2']).toBe('full 503')
    expect(list.expanded.value.has('m2')).toBe(false)
    expect(list.error.value).toBeNull() // 不污染列表级错误
    await list.expandMessage('m2') // 重试
    expect(list.expandErrors.value['m2']).toBeUndefined()
    expect(firstText(list, 'm2')).toBe('重试后全文')
    expect(list.expanded.value.has('m2')).toBe(true)
  })
})

describe('useMessages digest（追加语义：只刷新首页）', () => {
  it('本会话 digest → ≤1/5s trailing 节流重拉首页', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getMessages).toHaveBeenCalledTimes(1) // 窗口内合并
    await vi.advanceTimersByTimeAsync(1)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
  })

  it('多次 digest 合并为一次重拉', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest(digestOf('sess-1'))
    list.onDigest(digestOf('sess-1'))
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('他会话 digest 忽略', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest(digestOf('sess-other'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(1)
  })

  it('digest 路径：深页保留、已展开 full 不回退为 skeleton、首页数据刷新', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2'), textMsg('m3', '三')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null))
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2'), textMsg('m3', '三新'), textMsg('m4', '四')]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m2', 'm2 全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore() // 深页 [m1] → [m1,m2,m3]
    await list.expandMessage('m2')
    expect(firstText(list, 'm2')).toBe('m2 全文')

    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ids(list)).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(firstText(list, 'm2')).toBe('m2 全文') // 不回退：digest 是增量追加语义
    expect(firstText(list, 'm3')).toBe('三新') // 首页已刷新
    expect(getMessageFull).toHaveBeenCalledTimes(1) // 不重取 full
  })

  it('digest 刷新失败保留旧列表（stale-but-valid）；重试成功清除错误', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockRejectedValueOnce(new Error('refresh 500'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一新')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(list.error.value).toBe('refresh 500')
    expect(ids(list)).toEqual(['m1'])
    await list.refresh() // 横幅重试
    expect(list.error.value).toBeNull()
    expect(firstText(list, 'm1')).toBe('一新')
  })

  it('初始加载在途时 digest 挂起 → 完成后补偿一次刷新', async () => {
    let release!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((resolve) => (release = resolve)))
      .mockResolvedValue(pageOf([textMsg('m1', '一')]))
    const { list } = setup()
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000) // 在途 → 挂起，不额外请求
    expect(getMessages).toHaveBeenCalledTimes(1)
    release(pageOf([textMsg('m1', '一')]))
    await vi.advanceTimersByTimeAsync(5_000) // 补偿调度 → refresh
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('初始加载失败后 digest 驱动整页重试', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(pageOf([textMsg('m1', '一')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.error.value).toBe('down')
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(list.error.value).toBeNull()
    expect(ids(list)).toEqual(['m1'])
  })
})

describe('useMessages digest messagesRevision（Phase A：slimapi 4.11.0 差分去重）', () => {
  it('revision 前进触发一次刷新；重复与回退不再触发', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1) // 初始加载

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 6 }) // 前进（-1 → 6）
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2) // trailing 一次刷新
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 6 }) // 重复
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 5 }) // 回退
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('他会话带 revision 的 digest 忽略，且不污染本会话 revision 水位', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ ...digestOf('sess-other'), messagesRevision: 100 }) // 更高 revision 也会话
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(1) // 仅初始加载

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 6 }) // 本会话 6 仍前进
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('无 revision 键 → 旧语义路径不变（每次本会话 digest 均调度，窗口内合并）', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest(digestOf('sess-1'))
    list.onDigest(digestOf('sess-1')) // 无 revision → 不做差分去重，照常合并调度
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2) // trailing 一次刷新

    list.onDigest(digestOf('sess-1')) // 新窗口再到达 → 再刷新（旧语义）
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(3)
  })

  it('切 session 后 revision 水位复位：新会话 rev=1 也能触发', async () => {
    const { sidRef, list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 7 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)

    sidRef.value = 'sess-2' // watch → resetForNewSession + loadInitial
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    list.onDigest({ ...digestOf('sess-2'), messagesRevision: 1 }) // 复位后 1 > -1
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(getMessages).toHaveBeenLastCalledWith('sess-2', { limit: 50, directory: '/work' })
  })

  it('onResync 复位 revision 水位：服务端重启后同 session 低 rev（1）也能再触发', async () => {
    // 单页 mock（nextCursor=null）：resync 权威首页必含锚点 m1 → 无 drain，
    // 每次 onResync 恰 +1 次调用（调用计数可精确断言）。
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1) // 初始加载

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 100 }) // 重启前水位 100
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)

    list.onResync() // SSE resync = 服务端重启边界镜像 → 复位 lastSeenRevision
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(3) // 权威恢复首页（含锚点，无 drain）

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 1 }) // 新进程 rev=1：复位后 1 > -1
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(4) // 必须再触发（未被 100 吞掉）
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
  })
})

describe('useMessages P1 since 差分状态机（Phase B：slimapi 4.11.0）', () => {
  it('首次 loadInitial 落 token：SYNCED 后 digest 走差分（query 含 since、无 before）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '你好')], 't1')) // #1 loadInitial（全量带 nextSince）
      .mockResolvedValueOnce(deltaPage([], [], 't2')) // #2 差分
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 6 }) // 前进 → SYNCED → 差分
    await vi.advanceTimersByTimeAsync(0) // 差分不经节流（revision 即去重）
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't1',
    })
    expect(vi.mocked(getMessages).mock.lastCall?.[1]).not.toHaveProperty('before')
    expect(ids(list)).toEqual(['m1'])
  })

  it('无 revision 键 digest：SYNCED 差分优先（区别于旧全量行为）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '你好')], 't1')) // #1 loadInitial
      .mockResolvedValueOnce(deltaPage([], [], 't2')) // #2 差分（无 revision 帧也走差分）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    list.onDigest(digestOf('sess-1')) // 旧语义降级帧：SYNCED → 差分优先
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't1',
    })
  })

  it('NO_TOKEN + revision 前进 → 走全量且落 token（下次触发转差分）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '你好')])) // #1 loadInitial（无 nextSince → NO_TOKEN）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '新'), textMsg('m2', '新增')], 't5')) // #2 全量 refresh
      .mockResolvedValueOnce(deltaPage([], [], 't6')) // #3 差分
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 3 })
    await vi.advanceTimersByTimeAsync(5_000) // trailing 全量（节流路径不变）
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
    expect(vi.mocked(getMessages).mock.lastCall?.[1]).not.toHaveProperty('since')
    expect(ids(list)).toEqual(['m1', 'm2'])

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 4 })
    await vi.advanceTimersByTimeAsync(0) // 已落 token → 转差分
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't5',
    })
  })

  it('增量 upsert：已知 mid 原位替换保序；展开中的消息保留旧 full 不回退 skeleton', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([placeholderMsg('m1'), textMsg('m2', '旧')], 't1'))
      .mockResolvedValueOnce(deltaPage([textMsg('m2', '新'), textMsg('m1', '替换后')], [], 't2'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.expandMessage('m1') // m1 展开（full 落地）
    expect(list.expanded.value.has('m1')).toBe(true)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'm2']) // 原位保序，不尾插重复
    expect(firstText(list, 'm2')).toBe('新') // 已知 mid 原位替换
    expect(firstText(list, 'm1')).toBe('全文') // 展开中：保留旧 full，不回退 skeleton/不取替换后
  })

  it('增量 upsert：新 mid 尾部 push（token 后产生的消息天然在全序尾部）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1'))
      .mockResolvedValueOnce(deltaPage([textMsg('m9', '九')], [], 't2'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'm9'])
  })

  it('removed：删已载 mid；命中 expanded 联动清 expanded/expandErrors', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), placeholderMsg('m2')], 't1'))
      .mockResolvedValueOnce(deltaPage([], ['m2'], 't2'))
    vi.mocked(getMessageFull).mockReset().mockRejectedValueOnce(new Error('expand 失败'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.expandMessage('m2') // 展开失败 → expandErrors[m2] 置位
    expect(list.expandErrors.value['m2']).toBeDefined()

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1']) // m2 被删
    expect(list.expanded.value.has('m2')).toBe(false)
    expect(list.expandErrors.value['m2']).toBeUndefined() // 联动清理
  })

  it('removed：未知 mid 静默跳过（本地缺席非错误）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1'))
      .mockResolvedValueOnce(deltaPage([], ['ghost'], 't2'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1']) // 列表不变、无异常
  })

  it('空增量：数组元素不变，token 滚动（下次差分用新 token）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1'))
      .mockResolvedValueOnce(deltaPage([], [], 't2'))
      .mockResolvedValueOnce(deltaPage([], [], 't3'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1'])
    expect(firstText(list, 'm1')).toBe('一')

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 3 })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't2', // token 已滚动
    })
  })

  it('reset 正常路径：since 请求返回全量形状 → 全量替换 + 滚 token + 不入错误态', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      vi.mocked(getMessages)
        .mockReset()
        .mockResolvedValueOnce(fullPage([placeholderMsg('m1'), textMsg('m2', '旧')], 't1'))
        .mockResolvedValueOnce(fullPage([textMsg('m1', '终稿'), textMsg('m3', '新')], 't3')) // since → 全量形状
        .mockResolvedValueOnce(deltaPage([], [], 't4'))
      const { list } = setup()
      await vi.advanceTimersByTimeAsync(0)
      await list.expandMessage('m1') // 展开保护对齐 mergeFirstPage
      expect(firstText(list, 'm1')).toBe('全文')

      list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
      await vi.advanceTimersByTimeAsync(0)
      expect(ids(list)).toEqual(['m1', 'm3']) // 全量替换：m2 消失、m3 进来
      expect(firstText(list, 'm1')).toBe('全文') // 展开中的保留旧 full
      expect(firstText(list, 'm3')).toBe('新')
      expect(list.error.value).toBeNull() // 不入错误态
      expect(infoSpy).toHaveBeenCalledTimes(1)

      list.onDigest({ ...digestOf('sess-1'), messagesRevision: 3 })
      await vi.advanceTimersByTimeAsync(0)
      expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
        limit: 50,
        directory: '/work',
        since: 't3', // 新 token
      })
    } finally {
      infoSpy.mockRestore()
    }
  })

  it('nextSince 缺席（竞争降级）：dropToken + DEGRADED + 触发一次全量兜底', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1'))
      .mockResolvedValueOnce(deltaPage([], [])) // 竞争降级形状（无 nextSince）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't9')) // #3 全量兜底
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(5_000) // DEGRADED → scheduleRefresh 全量兜底
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
    expect(vi.mocked(getMessages).mock.lastCall?.[1]).not.toHaveProperty('since')

    // 兜底全量带回 nextSince → 回 SYNCED，下次触发再走差分
    vi.mocked(getMessages).mockResolvedValueOnce(deltaPage([], [], 't10'))
    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 3 })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't9',
    })
  })

  it('400 invalid_params：console.error + dropToken + sinceBlocked（后续 tick 不再发 since）+ 全量自愈', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.mocked(getMessages)
        .mockReset()
        .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
        .mockRejectedValueOnce(
          new ApiError({ code: 'invalid_params', message: 'since 无效', httpStatus: 400 }),
        ) // #2 差分 400
        .mockResolvedValue(pageOf([textMsg('m1', '一')])) // #3+ 全量兜底（无 nextSince → 保持 DEGRADED/sinceBlocked）
      const { list } = setup()
      await vi.advanceTimersByTimeAsync(0)

      list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
      await vi.advanceTimersByTimeAsync(0) // 400 → 熔断
      expect(getMessages).toHaveBeenCalledTimes(2)
      expect(errSpy).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(5_000) // DEGRADED → 全量兜底 #3（无 since）
      expect(getMessages).toHaveBeenCalledTimes(3)
      expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
      expect(vi.mocked(getMessages).mock.lastCall?.[1]).not.toHaveProperty('since')

      await vi.advanceTimersByTimeAsync(60_000) // 兜底 tick：仍 DEGRADED → 全量（仍无 since）
      expect(getMessages).toHaveBeenCalledTimes(4)
      expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })

      // 自愈：全量带回 nextSince → sinceBlocked 解除 → tick 转差分
      vi.mocked(getMessages)
        .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't-h')) // #5 全量（tick）
        .mockResolvedValueOnce(deltaPage([], [], 't-h2')) // #6 差分（下一个 tick）
      await vi.advanceTimersByTimeAsync(60_000)
      expect(getMessages).toHaveBeenNthCalledWith(5, 'sess-1', { limit: 50, directory: '/work' })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
        limit: 50,
        directory: '/work',
        since: 't-h',
      })
      expect(list.error.value).toBeNull()
    } finally {
      errSpy.mockRestore()
    }
  })

  it('网络失败保 token：回 SYNCED，failCount=1，下个 tick 用旧 token 重试', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
      .mockRejectedValueOnce(new TypeError('网络瞬断')) // #2 差分网络失败
      .mockResolvedValueOnce(deltaPage([textMsg('m2', '二')], [], 't2')) // #3 tick 差分重试
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(list.error.value).toBeNull() // 网络失败静默（不污染列表/错误）

    await vi.advanceTimersByTimeAsync(60_000) // 兜底 tick：SYNCED → 差分（旧 token）
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't1', // token 保留
    })
    expect(ids(list)).toEqual(['m1', 'm2'])
  })

  it('连续 3 次网络失败 → DEGRADED → 下个 tick 全量自愈', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
      .mockRejectedValueOnce(new TypeError('网络失败 1')) // #2
      .mockRejectedValueOnce(new TypeError('网络失败 2')) // #3
      .mockRejectedValueOnce(new TypeError('网络失败 3')) // #4 → DEGRADED
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('m5', '五')], 't9')) // #5 tick 全量
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    for (let i = 0; i < 3; i++) {
      list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 + i })
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(getMessages).toHaveBeenCalledTimes(4) // init + 3 次差分尝试

    await vi.advanceTimersByTimeAsync(60_000) // tick：DEGRADED → 全量
    expect(getMessages).toHaveBeenCalledTimes(5)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
    expect(ids(list)).toEqual(['m1', 'm5'])
  })

  it('差分在途 digest 连发 3 次 → 合并仅 1 次尾随差分（用首响应 nextSince）', async () => {
    const hold = deferred<MessagesPage>()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
      .mockImplementationOnce(() => hold.promise) // #2 差分 A（在途，手动放行）
      .mockResolvedValueOnce(deltaPage([], [], 't3')) // #3 尾随差分 B
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 7 }) // 差分 A 启动
    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 8 }) // 在途 → pendingDelta
    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 9 }) // 在途 → 合并
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    hold.resolve(deltaPage([], [], 't2'))
    await vi.advanceTimersByTimeAsync(0) // A 落地 → finally 尾随 B（合并为一次）
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't2', // 首响应的 nextSince
    })
    await vi.advanceTimersByTimeAsync(10_000) // 无第三发
    expect(getMessages).toHaveBeenCalledTimes(3)
  })

  it('差分在途 loadMore 并发：互不覆盖（loadMore 无 since；差分按代次校验落地）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m2', '二'), textMsg('m3', '三')], 't1', 'cur-1')) // #1 首屏（深层）
    const hold = deferred<MessagesPage>()
    vi.mocked(getMessages).mockImplementationOnce(() => hold.promise) // #2 差分（在途）
    vi.mocked(getMessages).mockResolvedValueOnce(pageOf([textMsg('m1', '一')])) // #3 loadMore（before，无 since）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.hasMore.value).toBe(true)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 }) // 差分在途
    await list.loadMore() // 并发翻页：不加塞不取消
    expect(ids(list)).toEqual(['m1', 'm2', 'm3'])
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      before: 'cur-1',
      limit: 50,
      directory: '/work',
    })

    hold.resolve(deltaPage([textMsg('m9', '九')], [], 't2'))
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'm2', 'm3', 'm9']) // 差分尾插叠加，不覆盖翻页
  })

  it('差分在途 refresh bumpSeq → 差分响应丢弃，token 以全量为准', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
    const hold = deferred<MessagesPage>()
    vi.mocked(getMessages).mockImplementationOnce(() => hold.promise) // #2 差分（在途）
    vi.mocked(getMessages).mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('m2', '二')], 't5')) // #3 refresh 全量
    vi.mocked(getMessages).mockResolvedValueOnce(deltaPage([], [], 't6')) // #4 后续差分
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 }) // 差分在途
    await list.refresh() // 权威 refresh：bumpSeq → 差分响应将作废
    expect(ids(list)).toEqual(['m1', 'm2'])

    hold.resolve(deltaPage([textMsg('mX', '应作废')], [], 't-stale'))
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'm2']) // mX 未落地
    expect(ids(list)).not.toContain('mX')

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 3 })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't5', // token 以全量响应为准，非 t-stale
    })
  })

  it('切 session 中途旧差分响应返回 → 丢弃，无跨 sid 污染', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('a1', '会话A')], 't-a')) // #1 sess-1 loadInitial
    const hold = deferred<MessagesPage>()
    vi.mocked(getMessages).mockImplementationOnce(() => hold.promise) // #2 sess-1 差分（在途）
    vi.mocked(getMessages).mockResolvedValueOnce(pageOf([textMsg('b1', '会话B')])) // #3 sess-2 loadInitial
    const { sidRef, list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 }) // 差分在途
    sidRef.value = 'sess-2' // 切会话：reset + loadInitial
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['b1'])

    hold.resolve(deltaPage([textMsg('aX', '旧会话增量')], [], 't-a2'))
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['b1']) // 旧差分整包丢弃
    expect(getMessages).toHaveBeenCalledTimes(3) // 无额外触发（不误调度全量）
  })

  it('切走再切回：token 域隔离，不错用他会话 token', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('a1', 'A')], 't-a')) // #1 sess-1
      .mockResolvedValueOnce(fullPage([textMsg('b1', 'B')], 't-b')) // #2 sess-2
      .mockResolvedValueOnce(fullPage([textMsg('a1', 'A'), textMsg('a2', 'A2')], 't-a2')) // #3 切回 sess-1
      .mockResolvedValueOnce(deltaPage([], [], 't-a3')) // #4 差分
    const { sidRef, list } = setup('sess-1')
    await vi.advanceTimersByTimeAsync(0)

    sidRef.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    sidRef.value = 'sess-1' // 切回：重新 loadInitial（token 域隔离）
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['a1', 'a2'])

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 5 }) // 复位后 rev 水位从零
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't-a2', // 既非 t-b（他会话）也非 t-a（切回前的旧值）
    })
  })

  it('clearSyncTokens()：token 全清，下触发降全量经钩子重建', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('m2', '二')], 't2')) // #2 全量重建
      .mockResolvedValueOnce(deltaPage([], [], 't3')) // #3 差分
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    clearSyncTokens() // epoch 变镜像（MainShell 接线）：旧 token 全作废
    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 }) // SYNCED 标签但 token 已空 → 降全量
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
    expect(vi.mocked(getMessages).mock.lastCall?.[1]).not.toHaveProperty('since')

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 3 })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't2', // 钩子重建
    })
  })

  it('token Map 容量 LRU：插 9 个 (dir,sid) 后最旧逐出（cap=8）', async () => {
    vi.mocked(getMessages).mockReset()
    const scopes: ReturnType<typeof effectScope>[] = []
    const lists: { sid: string; list: UseMessagesReturn }[] = []
    try {
      // 同一 directory 下 9 个会话各建一个 composable（共享模块级 token Map）
      for (let i = 1; i <= 9; i++) {
        vi.mocked(getMessages).mockResolvedValueOnce(fullPage([textMsg(`m${i}`, `会话${i}`)], `t-${i}`))
        const s = effectScope()
        scopes.push(s)
        const sidRef = ref(`sess-${i}`)
        const dirRef = ref('/work')
        lists.push({ sid: `sess-${i}`, list: s.run(() => useMessages(sidRef, { directory: dirRef }))! })
        await vi.advanceTimersByTimeAsync(0)
      }
      // cap=8 → sess-1（最旧）被逐出；sess-9 最新保留
      const first = lists[0]!
      first.list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 }) // 标签 SYNCED 但 token 已逐出
      await vi.advanceTimersByTimeAsync(0)
      // 降全量路径：scheduleRefresh 5s trailing
      vi.mocked(getMessages).mockResolvedValueOnce(pageOf([textMsg('m1', '会话1')]))
      await vi.advanceTimersByTimeAsync(5_000)
      expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
      expect(vi.mocked(getMessages).mock.lastCall?.[1]).not.toHaveProperty('since')

      const last = lists[8]!
      last.list.onDigest({ ...digestOf('sess-9'), messagesRevision: 2 })
      await vi.advanceTimersByTimeAsync(0)
      expect(getMessages).toHaveBeenLastCalledWith('sess-9', {
        limit: 50,
        directory: '/work',
        since: 't-9', // 仍在 Map 内 → 差分
      })
    } finally {
      for (const s of scopes) s.stop()
    }
  })

  it('差分 → reset → 差分交替：token 正确滚动，无残留旧 mid', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('m2', '二')], 't1')) // #1
      .mockResolvedValueOnce(deltaPage([textMsg('m2', '二新')], [], 't2')) // #2 差分（upsert）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('m3', '三')], 't3')) // #3 reset（全量形状）
      .mockResolvedValueOnce(deltaPage([textMsg('m4', '四')], ['m1'], 't4')) // #4 差分（尾插+删除）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'm2'])
    expect(firstText(list, 'm2')).toBe('二新')

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 3 })
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'm3']) // 全量替换：m2 消失
    expect(firstText(list, 'm2')).toBeUndefined()

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 4 })
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m3', 'm4']) // m1 删 + m4 尾插；无 m2 残留
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't3',
    })
  })

  it('阻断①回归：差分建索引 → loadMore 前插 → 再差分 upsert：无消息丢失、无重复 mid、序正确', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m3', '三'), textMsg('m4', '四')], 't1', 'cur-1')) // #1 首屏（深层）
      .mockResolvedValueOnce(deltaPage([textMsg('m4', '四新')], [], 't2')) // #2 差分①（建索引）
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一'), textMsg('m2', '二')], null)) // #3 loadMore 前插
      .mockResolvedValueOnce(deltaPage([textMsg('m4', '四新2')], [], 't3')) // #4 差分②（空 removed：陈旧索引判别点）
      .mockResolvedValueOnce(deltaPage([textMsg('m2', '二新')], ['m3'], 't4')) // #5 差分③（removed+upsert）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.hasMore.value).toBe(true)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 }) // 差分①：upsert m4，索引建于 [m3,m4]
    await vi.advanceTimersByTimeAsync(0)
    expect(firstText(list, 'm4')).toBe('四新')

    await list.loadMore() // 前插 → [m1,m2,m3,m4]（结构性写入；索引若不在差分入口重建即陈旧）
    expect(ids(list)).toEqual(['m1', 'm2', 'm3', 'm4'])

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 3 }) // 差分②：空 removed + upsert m4
    await vi.advanceTimersByTimeAsync(0)
    // 修复前：陈旧索引（m4@1）把 m4 写进下标 1——m2 被覆盖丢失、m4 双份。
    const got = ids(list)
    expect(got).toEqual(['m1', 'm2', 'm3', 'm4']) // 原位替换（m4@3）
    expect(new Set(got).size).toBe(got.length) // 无重复 mid
    expect(firstText(list, 'm2')).toBe('二') // 未被覆盖
    expect(firstText(list, 'm4')).toBe('四新2') // 原位替换成功

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 4 }) // 差分③：removed m3 + upsert m2
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'm2', 'm4'])
    expect(firstText(list, 'm2')).toBe('二新')
  })

  it('阻断②回归：差分永挂 → refresh 全量接管（bump 释闸 + 落新 token）→ 后续 digest 以新 token 差分成功', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
      .mockImplementationOnce(() => new Promise<MessagesPage>(() => {})) // #2 差分 A（永不结算）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('m2', '二')], 't5')) // #3 refresh 全量
      .mockResolvedValueOnce(deltaPage([textMsg('m9', '九')], [], 't6')) // #4 新差分（正常结算）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 }) // 差分 A 启动（永挂）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    await list.refresh() // 权威全量：bumpSeq 废止 A 的所有权 + 释放差分闸 + 落 token t5
    expect(ids(list)).toEqual(['m1', 'm2'])

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 3 })
    await vi.advanceTimersByTimeAsync(0)
    // 修复前：deltaInFlight 仍被永挂的 A 占据 → 此 digest 只置 pendingDelta、
    // 永无消费（差分通道锁死）。修复后：以全量返回的 nextSince 正常差分。
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't5',
    })
    expect(ids(list)).toEqual(['m1', 'm2', 'm9'])
  })

  it('建议项回归：removed 撤销在途 /full 所有权；晚到 full 对已删 mid 整包丢弃（不回写 expanded）', async () => {
    const hold = deferred<MessageSkeleton>()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), placeholderMsg('m2')], 't1')) // #1
      .mockResolvedValueOnce(deltaPage([], ['m2'], 't2')) // #2 差分：removed m2
    vi.mocked(getMessageFull).mockReset().mockImplementationOnce(() => hold.promise)
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    void list.expandMessage('m2') // 展开启动（expanding 同步占位，full 在途）
    expect(list.expanding.value.has('m2')).toBe(true)

    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 }) // 差分：删 m2 → 撤销在途所有权
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1'])
    expect(list.expanding.value.has('m2')).toBe(false) // 防御 a：所有权已撤销

    hold.resolve(textMsg('m2', '晚到的全文')) // 晚到 full：代次未变（差分不 bump）→ 靠成员校验丢弃
    await vi.advanceTimersByTimeAsync(0)
    expect(list.expanded.value.has('m2')).toBe(false) // 防御 b：不回写 expanded（修复前泄漏）
    expect(list.expanding.value.has('m2')).toBe(false)
    expect(list.expandErrors.value['m2']).toBeUndefined()
    expect(ids(list)).toEqual(['m1']) // 不回插消息
  })

  it('建议项回归（reject 路径）：晚到 full 失败对已删 mid 同样静默丢弃（不回写 expandErrors）', async () => {
    // 与上一条对称：覆盖 catch 分支的成员校验（修复前 removed 清掉错误后
    // 会凭空回写「不可见消息」的孤儿错误）。
    let rejectFull!: (err: unknown) => void
    const pending = new Promise<MessageSkeleton>((_, reject) => {
      rejectFull = reject
    })
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), placeholderMsg('m2')], 't1')) // #1
      .mockResolvedValueOnce(deltaPage([], ['m2'], 't2')) // #2 差分：removed m2
    vi.mocked(getMessageFull).mockReset().mockImplementationOnce(() => pending)
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    void list.expandMessage('m2') // 展开启动（full 在途）
    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 2 }) // 差分：删 m2 → 撤销所有权 + 清 expandErrors
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1'])
    expect(list.expandErrors.value['m2']).toBeUndefined()

    rejectFull(new Error('晚到的网络失败')) // 晚到 full reject：代次未变 → 靠 catch 侧成员校验丢弃
    await vi.advanceTimersByTimeAsync(0)
    expect(list.expandErrors.value['m2']).toBeUndefined() // 不回写孤儿错误（修复前污染）
    expect(list.expanded.value.has('m2')).toBe(false)
    expect(list.expanding.value.has('m2')).toBe(false)
    expect(ids(list)).toEqual(['m1'])
    expect(list.error.value).toBeNull() // 会话级错误不受污染
  })
})

describe('useMessages resync（F1：权威冷启动恢复）', () => {
  it('冷启动 + 锚点 drain 覆盖深页；已展开 full 重验证取新内容', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2'), textMsg('m3', '三')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null))
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2'), textMsg('m3', '三新'), textMsg('m4', '四')], 'cur-9'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一新')], null))
    vi.mocked(getMessageFull)
      .mockReset()
      .mockResolvedValueOnce(textMsg('m2', 'm2 的旧全文'))
      .mockResolvedValueOnce(textMsg('m2', 'm2 的新全文')) // 断连后内容已变
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore() // [m1,m2,m3]，锚点 m1，pagesLoaded=2
    await list.expandMessage('m2')
    expect(firstText(list, 'm2')).toBe('m2 的旧全文')

    list.onResync()
    await vi.advanceTimersByTimeAsync(0) // Q3：零延迟冷启动 + drain + 重验证（同批 microtask 合并）
    expect(getMessages).toHaveBeenCalledTimes(4) // 权威首页 + drain 一页
    expect(getMessageFull).toHaveBeenCalledTimes(2) // 初次展开 + resync 重验证
    expect(ids(list)).toEqual(['m1', 'm2', 'm3', 'm4']) // 权威顺序：旧→新
    expect(firstText(list, 'm2')).toBe('m2 的新全文') // part.removed 无 digest → 必须重取
    expect(firstText(list, 'm1')).toBe('一新') // 深页以权威数据为准
    expect(list.expanded.value.has('m2')).toBe(true) // 仍在权威列表 → 保持展开
    expect(list.recovering.value).toBe(false)
    expect(list.hasMore.value).toBe(false) // drain 游标尽
  })

  it('断连期间被删的深页消息消失，其展开态/错误一并清除', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m3', '三'), textMsg('m4', '四')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一'), textMsg('m2', '二')], null))
      .mockResolvedValueOnce(pageOf([textMsg('m3', '三新'), textMsg('m4', '四新')], 'cur-9')) // m1/m2 已删
      .mockResolvedValueOnce(pageOf([textMsg('m0', '零')], null)) // 更旧一页，无 m1 → 游标尽
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m1', 'm1 全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore() // [m1,m2,m3,m4]
    await list.expandMessage('m1') // 深页消息展开
    expect(list.expanded.value.has('m1')).toBe(true)

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ids(list)).toEqual(['m0', 'm3', 'm4']) // m1/m2 已删 → 从权威列表消失
    expect(list.expanded.value.has('m1')).toBe(false) // 展开态清除
    expect(list.expandErrors.value['m1']).toBeUndefined()
    expect(getMessageFull).toHaveBeenCalledTimes(1) // 不为已删消息浪费重取
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(list.recovering.value).toBe(false)
  })

  it('锚点永不出现时 drain 以之前的页数为上限封顶（不悬挂、无额外请求）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m5', '五')], 'c1'))
      .mockResolvedValueOnce(pageOf([textMsg('m3', '三'), textMsg('m4', '四')], 'c2'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一'), textMsg('m2', '二')], 'c3'))
      .mockResolvedValueOnce(pageOf([textMsg('m6', '六')], 'c9'))
      .mockResolvedValueOnce(pageOf([textMsg('mb', 'b')], 'c8'))
      .mockResolvedValueOnce(pageOf([textMsg('ma', 'a')], 'c7'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore()
    await list.loadMore() // pagesLoaded=3，锚点 m1（断连期间被删）

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(6) // 初始+2 翻页 + 权威首页+2 drain（=页数上限）即停
    await vi.advanceTimersByTimeAsync(60_000) // 再等一分钟：Phase C 后兜底 tick 三态分发——
    expect(getMessages).toHaveBeenCalledTimes(6) // 无 token（mock 页无 nextSince）→ 空转零请求（盲轮询已删）
    expect(ids(list)).toEqual(['ma', 'mb', 'm6']) // drain 前插的权威深页
    expect(list.hasMore.value).toBe(true) // 游标未尽（c7）：用户仍可手动翻页
    expect(list.recovering.value).toBe(false)
    expect(list.error.value).toBeNull()
  })

  it('同一节流窗口内 digest 与 resync 合并为一次权威恢复（resync 升级覆盖 refresh）', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest(digestOf('sess-1'))
    list.onResync()
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2) // 初始 + 一次冷启动
    expect(list.recovering.value).toBe(false)
  })

  it('初始加载失败后 onResync 升级为整页 loadInitial 重试', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(pageOf([textMsg('m1', '你好')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.error.value).toBe('boom')
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(ids(list)).toEqual(['m1'])
    expect(list.error.value).toBeNull()
  })

  it('F1：在途 loadMore 响应晚于 resyncRecovery 到达 → 整包丢弃，权威快照未被改写', async () => {
    let releaseOlder!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二'), textMsg('m3', '三')], 'cur-old'))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseOlder = resolve)),
      )
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二新'), textMsg('m3', '三新')], 'cur-auth'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0) // 初始 [m2,m3]，游标 cur-old
    const older = list.loadMore() // 旧游标翻页在途（期间服务端已重构）
    list.onResync() // 恢复与在途翻页并发
    await vi.advanceTimersByTimeAsync(5_000) // 冷启动完成：权威首页含锚点 m2 → 无 drain
    expect(ids(list)).toEqual(['m2', 'm3'])
    expect(firstText(list, 'm2')).toBe('二新')
    expect(list.recovering.value).toBe(false)

    releaseOlder(pageOf([textMsg('m1', '断连前已删的深页消息')], 'cur-stale')) // 旧响应晚到
    await older
    // 权威快照未被改写：messages（m1 未被前插）+ nextCursor（hasMore 仍真、下次
    // 翻页用权威游标）+ pagesLoaded（无多余页预算）全部保持恢复后状态。
    expect(ids(list)).toEqual(['m2', 'm3'])
    expect(firstText(list, 'm2')).toBe('二新')
    expect(list.hasMore.value).toBe(true) // cur-auth 未被 cur-stale 覆盖
    expect(list.loadingMore.value).toBe(false) // 闸门释放
    expect(list.error.value).toBeNull()
    vi.mocked(getMessages).mockResolvedValue(pageOf([textMsg('m1', '一')], null))
    await list.loadMore()
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      before: 'cur-auth', // 后续翻页以权威游标为准
      limit: 50,
      directory: '/work',
    })
  })

  it('F1：在途 loadMore 响应晚于 loadInitial 到达 → 同样按代次丢弃', async () => {
    let releaseOlder!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二')], 'cur-old'))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseOlder = resolve)),
      )
      .mockResolvedValueOnce(pageOf([textMsg('m9', '九')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const older = list.loadMore()
    await list.loadInitial() // 翻页在途时整页重载（同世代内代次变化）
    expect(ids(list)).toEqual(['m9'])
    releaseOlder(pageOf([textMsg('m1', '旧深页')], null))
    await older
    expect(ids(list)).toEqual(['m9']) // 旧翻页被丢弃
    expect(list.hasMore.value).toBe(false)
  })

  it('F2：resync 首页失败 → recoveryError（非普通 error）+ retryRecovery 后重删消息确实消失', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '将被删'), textMsg('m2', '二')]))
      .mockRejectedValueOnce(new Error('recovery 503'))
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二新')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(list.recoveryError.value).toBe('recovery 503')
    expect(list.error.value).toBeNull() // 分立：恢复失败不占普通错误通道
    expect(ids(list)).toEqual(['m1', 'm2']) // 过渡显示旧数据
    expect(list.recovering.value).toBe(false)
    await list.retryRecovery() // 横幅重试：完整冷启动（非 refresh 降级）
    expect(list.recoveryError.value).toBeNull()
    expect(ids(list)).toEqual(['m2']) // m1 已删 → 权威恢复后消失
    expect(firstText(list, 'm2')).toBe('二新')
  })

  it('F10：resync 恢复在途时 session_idle 直通刷新跳过，不作废完整恢复', async () => {
    let releaseRecovery!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧列表')]))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseRecovery = resolve)),
      )
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(list.recovering.value).toBe(true)

    const skipped = list.refreshImmediate('m1')
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(list.recovering.value).toBe(true)

    releaseRecovery(pageOf([textMsg('m1', '恢复后的权威终稿')]))
    expect(await skipped).toEqual({ status: 'skipped-pending-resync' })
    await vi.advanceTimersByTimeAsync(0)
    expect(list.recovering.value).toBe(false)
    expect(firstText(list, 'm1')).toBe('恢复后的权威终稿')
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('F11：session_idle 终稿刷新替换 live 的旧 full，但保留非 live 消息的 expanded', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('live', 'live 骨架'), textMsg('other', 'other 骨架')]))
      .mockResolvedValueOnce(pageOf([textMsg('live', 'live 终稿骨架'), textMsg('other', 'other 新骨架')]))
    vi.mocked(getMessageFull)
      .mockReset()
      .mockResolvedValueOnce(textMsg('live', 'live 中途旧全文'))
      .mockResolvedValueOnce(textMsg('other', 'other 保留全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    await list.expandMessage('live')
    await list.expandMessage('other')
    expect(firstText(list, 'live')).toBe('live 中途旧全文')
    expect(firstText(list, 'other')).toBe('other 保留全文')

    const settled = await list.refreshImmediate('live')
    expect(settled).toEqual({ status: 'refreshed', freshIds: new Set(['live', 'other']) })
    expect(firstText(list, 'live')).toBe('live 终稿骨架')
    expect(list.expanded.value.has('live')).toBe(false)
    expect(firstText(list, 'other')).toBe('other 保留全文')
    expect(list.expanded.value.has('other')).toBe(true)
  })

  it('F13：freshIds 不包含 merge 保留的旧 live 对象', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('live', '旧 live'), textMsg('old', '旧消息')]))
      .mockResolvedValueOnce(pageOf([textMsg('new', '新消息')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    const settled = await list.refreshImmediate('live')
    expect(settled).toEqual({ status: 'refreshed', freshIds: new Set(['new']) })
    expect(ids(list)).toEqual(['live', 'old', 'new'])
    expect(firstText(list, 'live')).toBe('旧 live')
  })

  it('F15：首次成功页来自 refreshImmediate 后，loadMore 与 resyncRecovery 保留完整深页预算', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('初始失败'))
      .mockResolvedValueOnce(pageOf([textMsg('m3', '首页')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧一'), textMsg('m2', '旧二')], null))
      .mockResolvedValueOnce(pageOf([textMsg('m4', '新首页')], 'cur-2'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '新旧一'), textMsg('m2', '新旧二')], null))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.error.value).toBe('初始失败')

    await expect(list.refreshImmediate()).resolves.toEqual({
      status: 'refreshed',
      freshIds: new Set(['m3']),
    })
    await list.loadMore()
    expect(ids(list)).toEqual(['m1', 'm2', 'm3'])

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ids(list)).toEqual(['m1', 'm2', 'm4'])
    expect(list.hasMore.value).toBe(false)
    expect(getMessages).toHaveBeenCalledTimes(5)
  })

  it('F15：正常 loadInitial 路径仍以一页计数，resyncRecovery 深页预算不回归', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m3', '首页')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧一'), textMsg('m2', '旧二')], null))
      .mockResolvedValueOnce(pageOf([textMsg('m4', '新首页')], 'cur-2'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '新旧一'), textMsg('m2', '新旧二')], null))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore()
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ids(list)).toEqual(['m1', 'm2', 'm4'])
    expect(list.hasMore.value).toBe(false)
    expect(getMessages).toHaveBeenCalledTimes(4)
  })

  it('F2：drain 中途失败 → retryRecovery 复用原上下文完成 drain，权威数据落地', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m3', '三')], 'c1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一'), textMsg('m2', '二')], null))
      .mockResolvedValueOnce(pageOf([textMsg('m4', '四'), textMsg('m5', '五')], 'd1'))
      .mockRejectedValueOnce(new Error('drain 500'))
      .mockResolvedValueOnce(pageOf([textMsg('m4', '四'), textMsg('m5', '五')], 'd1')) // 重试首页
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一'), textMsg('m2', '二')], null)) // 重试 drain
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore() // [m1,m2,m3]，锚点 m1，pagesLoaded=2
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    // 首页已落地（m3 已删）但 drain 失败 → recoveryError 等待重试
    expect(ids(list)).toEqual(['m4', 'm5'])
    expect(list.recoveryError.value).toBe('drain 500')
    expect(list.hasMore.value).toBe(true) // d1 未尽
    await list.retryRecovery() // 复用 {anchor: m1, pageCap: 2}：不被部分落地列表的锚点收缩
    expect(list.recoveryError.value).toBeNull()
    expect(ids(list)).toEqual(['m1', 'm2', 'm4', 'm5']) // 权威深页完整落地
    expect(list.hasMore.value).toBe(false)
  })

  it('F2：普通刷新失败 → 重试仍走 refresh（不触发冷启动、不置 recoveryError）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二'), textMsg('m3', '三')], 'c1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null))
      .mockRejectedValueOnce(new Error('refresh 500'))
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二新'), textMsg('m3', '三')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore() // 深页 [m1]
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(list.error.value).toBe('refresh 500')
    expect(list.recoveryError.value).toBeNull() // 分立：非恢复失败
    expect(ids(list)).toEqual(['m1', 'm2', 'm3']) // stale-but-valid
    await list.refresh() // 横幅重试（refresh 语义）
    expect(list.error.value).toBeNull()
    expect(ids(list)).toEqual(['m1', 'm2', 'm3']) // 深页保留（非冷启动清空）
    expect(firstText(list, 'm2')).toBe('二新')
    expect(getMessages).toHaveBeenCalledTimes(4) // 初始+翻页+失败刷新+重试刷新：无 drain 额外请求
  })

  it('F1：在途展开响应晚于 resync 权威替换 → 旧 full 整包丢弃零副作用（成功与失败两分支）', async () => {
    let releaseOk!: (m: MessageSkeleton) => void
    let rejectErr!: (e: Error) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2'), placeholderMsg('m3')]))
      .mockResolvedValueOnce(pageOf([textMsg('m9', '九')])) // 权威：m2/m3 均已删
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((resolve) => (releaseOk = resolve)))
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((_, reject) => (rejectErr = reject)))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const e2 = list.expandMessage('m2') // 在途（成功分支）
    const e3 = list.expandMessage('m3') // 在途（失败分支）

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 冷启动完成：权威 [m9]，m2/m3 已删
    expect(ids(list)).toEqual(['m9'])
    expect(list.recovering.value).toBe(false)

    releaseOk(textMsg('m2', '过期的全文'))
    await e2
    expect(ids(list)).toEqual(['m9']) // 旧 full 未写入 messages
    expect(list.messages.value.some((m) => JSON.stringify(m).includes('过期的全文'))).toBe(false)
    expect(list.expanded.value.has('m2')).toBe(false) // 已删消息未被重新加入 expanded

    rejectErr(new Error('过期的失败'))
    await e3
    expect(list.expandErrors.value['m3']).toBeUndefined() // stale 失败未写入 expandErrors
    expect(list.error.value).toBeNull()
    expect(list.expanding.value.size).toBe(0) // 槽位均已自行释放（无接管者）
  })

  it('F1：恢复中重验证 full 被并发 loadInitial 作废 → 响应晚到零副作用，列表保持 loadInitial 权威值', async () => {
    let releaseReval!: (m: MessageSkeleton) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2')])) // 初始
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2')])) // 恢复首页（m2 仍在）
      .mockResolvedValueOnce(pageOf([textMsg('m2', '权威骨架文本')])) // 并发 loadInitial
    vi.mocked(getMessageFull)
      .mockReset()
      .mockResolvedValueOnce(textMsg('m2', '展开的全文')) // 初次展开
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((resolve) => (releaseReval = resolve)))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.expandMessage('m2')
    expect(firstText(list, 'm2')).toBe('展开的全文')

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复：重验证 full 在途（recovering 中）
    expect(list.recovering.value).toBe(true)
    const init = list.loadInitial() // 并发整页加载作废恢复
    await vi.advanceTimersByTimeAsync(0)
    await init
    expect(firstText(list, 'm2')).toBe('权威骨架文本') // loadInitial 权威骨架

    releaseReval(textMsg('m2', '重验证晚到的全文'))
    await vi.advanceTimersByTimeAsync(0)
    expect(firstText(list, 'm2')).toBe('权威骨架文本') // 晚到 full 被丢弃，未覆盖权威值
    expect(list.recovering.value).toBe(false) // 恢复协程随后结算（被作废路径）
    expect(getMessageFull).toHaveBeenCalledTimes(2)
  })

  it('F2：永不结算的 loadMore 不永久占用闸门 → resync 归还后用权威游标正常翻页', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二'), textMsg('m3', '三')], 'cur-old'))
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((): void => {})) // 永不结算
      .mockResolvedValueOnce(pageOf([textMsg('m4', '四')], 'cur-auth')) // 恢复权威首页
      .mockResolvedValueOnce(pageOf([textMsg('m0', '零')], null)) // 新代次翻页
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    void list.loadMore() // 旧翻页永久挂起
    expect(list.loadingMore.value).toBe(true)

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复完成：闸门已由代次切换同步归还
    expect(list.recovering.value).toBe(false)
    expect(list.loadingMore.value).toBe(false) // 按钮未禁用
    expect(ids(list)).toEqual(['m4']) // 权威数据落地

    await list.loadMore() // 新代次翻页：用权威游标
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      before: 'cur-auth',
      limit: 50,
      directory: '/work',
    })
    expect(ids(list)).toEqual(['m0', 'm4'])
    expect(list.hasMore.value).toBe(false)
    expect(list.loadingMore.value).toBe(false)
  })
})

describe('useMessages 首屏 100 条折算 drain 预算（rev-sgpt Major 4）', () => {
  /** 连续编号消息 m(offset+1)..m(offset+count)，升序（旧→新）。 */
  function msgs(count: number, offset = 0): MessageSkeleton[] {
    return Array.from({ length: count }, (_, i) => textMsg(`m${offset + i + 1}`, `m${offset + i + 1} 文本`))
  }

  function idList(count: number, offset = 0): string[] {
    return Array.from({ length: count }, (_, i) => `m${offset + i + 1}`)
  }

  it('初始 100 条 → 一次正常 resync 恢复 50+50 两页：列表不截断、锚点保留、expanded 状态保留', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf(msgs(100))) // #1 首屏 100 条（服务端无更旧）
      .mockResolvedValueOnce(pageOf(msgs(50, 50), 'c1')) // #2 恢复权威首页（最新 50：m51..m100）
      .mockResolvedValueOnce(pageOf(msgs(50), null)) // #3 drain 第二页（m1..m50，含锚点 m1）
    vi.mocked(getMessageFull)
      .mockReset()
      .mockResolvedValueOnce(textMsg('m30', 'm30 旧全文'))
      .mockResolvedValueOnce(textMsg('m30', 'm30 新全文')) // resync 重验证取新内容
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenNthCalledWith(1, 'sess-1', { limit: 100, directory: '/work' })
    expect(ids(list)).toEqual(idList(100))

    await list.expandMessage('m30') // 更旧半区（第二张 50 条页内）消息展开
    expect(firstText(list, 'm30')).toBe('m30 旧全文')

    list.onResync()
    await vi.advanceTimersByTimeAsync(0) // Q3：零延迟启动恢复（不等 5s 节流窗）
    // 恢复恰拉两页：权威首页 50 + drain 50（ceil(100/50)=2 预算折算）
    expect(getMessages).toHaveBeenNthCalledWith(2, 'sess-1', { limit: 50, directory: '/work' })
    expect(getMessages).toHaveBeenNthCalledWith(3, 'sess-1', { before: 'c1', limit: 50, directory: '/work' })
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(ids(list)).toEqual(idList(100)) // 不截断：恢复前锚点 m1 仍在最旧端
    expect(list.expanded.value.has('m30')).toBe(true) // 深页展开态保留（重验证成功）
    expect(firstText(list, 'm30')).toBe('m30 新全文')
    expect(getMessageFull).toHaveBeenCalledTimes(2) // 初次展开 + resync 重验证
    expect(list.recovering.value).toBe(false)
    expect(list.hasMore.value).toBe(false) // drain 游标尽
    expect(list.error.value).toBeNull()
  })

  it('边界：初始恰 50 条（ceil=1）→ resync 首页后不 drain 第二页', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf(msgs(50))) // #1 首屏恰 50 条
      // #2 恢复首页：断连期间 m1 已删、m51/m52 新到 → 最新 50 = m3..m52，锚点 m1 不在
      .mockResolvedValueOnce(pageOf(msgs(50, 2), 'c1'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(idList(50))

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2) // 仅权威首页：pagesLoaded(1) = pageCap(1) → 不 drain
    expect(getMessages).toHaveBeenNthCalledWith(2, 'sess-1', { limit: 50, directory: '/work' })
    expect(ids(list)).toEqual(idList(50, 2)) // m3..m52
    expect(list.hasMore.value).toBe(true) // c1 未尽：预算封顶（锚点未覆盖，同「页数上限」语义）
    expect(list.recovering.value).toBe(false)
  })

  it('边界：初始 51 条（ceil=2）→ resync 首页后恰 drain 一页后封顶', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf(msgs(51))) // #1 首屏 51 条 → ceil(51/50)=2
      .mockResolvedValueOnce(pageOf(msgs(50, 2), 'c1')) // #2 恢复首页 m3..m52（m1 删、m52 新到）
      .mockResolvedValueOnce(pageOf([textMsg('m2', 'm2 文本')], 'c2')) // #3 drain：仅剩 m2（锚点 m1 已删）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(3) // 权威首页 + 恰一页 drain（预算 2）
    expect(getMessages).toHaveBeenNthCalledWith(3, 'sess-1', { before: 'c1', limit: 50, directory: '/work' })
    expect(ids(list)).toEqual(['m2', ...idList(50, 2)]) // m2..m52 全量落地（51 条深度保真）
    expect(list.hasMore.value).toBe(true) // c2 未尽（更旧历史仍在）
    expect(list.recovering.value).toBe(false)
  })

  it('100 条首开 → 普通刷新不回退深层游标 → loadMore 不重复取第二组 50 条', async () => {
    const older = Array.from({ length: 10 }, (_, i) => textMsg(`o${i + 1}`, `o${i + 1} 文本`)) // c0 之前的真更旧历史
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf(msgs(100), 'c0')) // #1 首屏 100 条（c0 指向第 100 条之前）
      .mockResolvedValueOnce(pageOf(msgs(50, 51), 'c1')) // #2 digest 刷新首页 m52..m101（1 新到；c1 仅指向 m52 之前）
      .mockResolvedValueOnce(pageOf(older, null)) // #3 loadMore：从深层 c0 取真更旧一页
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenNthCalledWith(1, 'sess-1', { limit: 100, directory: '/work' })

    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenNthCalledWith(2, 'sess-1', { limit: 50, directory: '/work' })
    expect(ids(list)).toEqual(idList(101)) // 合并新首页：m1..m101（无重复）

    await list.loadMore()
    // 关键：loadMore 用首开的深层游标 c0（未被刷新覆盖），不向 c1 重复取已缓存的第二组 50 条
    expect(getMessages).toHaveBeenNthCalledWith(3, 'sess-1', { before: 'c0', limit: 50, directory: '/work' })
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(ids(list)).toEqual([...older.map((m) => m.info.id), ...idList(101)]) // 新增恰 10 条真更旧消息
    expect(list.hasMore.value).toBe(false) // 更旧页游标尽
    expect(list.loadingMore.value).toBe(false)
  })
})

describe('useMessages directory fail-closed（F3：列表与 full 请求全部零调用）', () => {
  it('无 opts（运行时违约）→ 列表端点零请求 + 列表级错误', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      scope = effectScope()
      const sidRef = ref('sess-1')
      const list = scope.run(
        () => useMessages(sidRef, undefined as unknown as UseMessagesOptions),
      )!
      await vi.advanceTimersByTimeAsync(0) // 创建即冷启动也被拦截
      expect(getMessages).not.toHaveBeenCalled()
      expect(getMessageFull).not.toHaveBeenCalled()
      expect(list.error.value).toContain('缺少会话目录')
      await list.loadMore()
      await list.refresh()
      await list.retryRecovery()
      list.onResync()
      await vi.advanceTimersByTimeAsync(5_000)
      await list.expandMessage('m1')
      expect(getMessages).not.toHaveBeenCalled() // 列表端点始终零调用
      expect(getMessageFull).not.toHaveBeenCalled()
      expect(list.error.value).toContain('缺少会话目录')
      expect(list.expanded.value.size).toBe(0)
      expect(errSpy).toHaveBeenCalled()
    } finally {
      errSpy.mockRestore()
    }
  })

  it('空串 directory → 同样零请求（含冷启动与帧驱动重试）', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { list } = setup('sess-1', '')
      await vi.advanceTimersByTimeAsync(0)
      list.onDigest(digestOf('sess-1'))
      await vi.advanceTimersByTimeAsync(5_000)
      list.onResync()
      await vi.advanceTimersByTimeAsync(5_000)
      await list.expandMessage('m1')
      expect(getMessages).not.toHaveBeenCalled()
      expect(getMessageFull).not.toHaveBeenCalled()
      expect(list.error.value).toContain('缺少会话目录')
    } finally {
      errSpy.mockRestore()
    }
  })
})

describe('useMessages 错误态与会话切换', () => {
  it('初始加载失败 → 列表级错误；重试成功恢复', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.error.value).toBe('offline')
    expect(list.messages.value.length).toBe(0)
    await list.loadInitial() // 重试按钮
    expect(list.error.value).toBeNull()
    expect(ids(list)).toEqual(['m1'])
  })

  it('切换会话：全量重置并自动拉取新会话首页', async () => {
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m1', '全文'))
    const { sidRef, list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.expandMessage('m1')
    expect(list.expanded.value.size).toBe(1)
    sidRef.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenLastCalledWith('sess-2', { limit: 100, directory: '/work' }) // 切换会话首页 100
    expect(list.expanded.value.size).toBe(0) // 展开态重置
    expect(list.messages.value.length).toBe(1) // 新会话首页
  })
})

describe('useMessages 统一代次-闸门所有权（第五轮系统性收敛）', () => {
  it('F1：永不结算的旧 /full 不锁死展开槽——resync 归还槽位后可重展开', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2')]))
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2')])) // 恢复首页：m2 仍在权威列表
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((): void => {})) // 永不结算
      .mockResolvedValueOnce(textMsg('m2', '重展开后的全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    void list.expandMessage('m2') // 旧展开永久挂起（finally 永不运行）
    expect(list.expanding.value.has('m2')).toBe(true)

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复完成：bumpSeq 已归还展开槽
    expect(list.recovering.value).toBe(false)
    expect(list.expanding.value.size).toBe(0) // 槽位已清——按钮恢复可点
    expect(list.expanded.value.has('m2')).toBe(false) // 旧展开从未落地

    await list.expandMessage('m2') // 重新展开成功（此前被永久锁死）
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    expect(firstText(list, 'm2')).toBe('重展开后的全文')
    expect(list.expanded.value.has('m2')).toBe(true)
    expect(list.expanding.value.size).toBe(0)
  })

  it('F2：refresh 在途 → loadMore 被拒零请求；落地后用新游标正常翻页', async () => {
    let releaseRefresh!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二'), textMsg('m3', '三')], 'cur-old'))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseRefresh = resolve)),
      )
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.hasMore.value).toBe(true)

    const refetch = list.refresh() // 首页刷新在途（第 2 次调用）
    expect(list.refreshing.value).toBe(true)
    await list.loadMore() // 刷新在途期间翻页 → 守卫拒绝
    expect(getMessages).toHaveBeenCalledTimes(2) // 零新请求（仅初始+在途刷新）
    expect(list.loadingMore.value).toBe(false)

    releaseRefresh(pageOf([textMsg('m2', '二'), textMsg('m3', '三')], 'cur-new')) // 刷新落地
    await refetch
    expect(list.refreshing.value).toBe(false) // finally 所有权释放

    await list.loadMore() // 用新游标正常翻页
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      before: 'cur-new',
      limit: 50,
      directory: '/work',
    })
    expect(ids(list)).toEqual(['m1', 'm2', 'm3'])
  })

  it('F2：loadMore 在途 → refresh 接管代次并归还翻页闸；旧翻页晚到被丢弃不污染', async () => {
    let releaseOlder!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二')], 'cur-old'))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseOlder = resolve)),
      )
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二新'), textMsg('m9', '九')], 'cur-new'))
      .mockResolvedValueOnce(pageOf([textMsg('m0', '零')], null))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const older = list.loadMore() // 旧游标翻页在途
    expect(list.loadingMore.value).toBe(true)

    const refetch = list.refresh() // refresh 启动：bumpSeq 同步归还翻页闸
    expect(list.loadingMore.value).toBe(false) // 按钮立即可用（旧请求不再占闸）
    await refetch // refresh 落地：锚点合并（m2 重叠）→ [m2,m9] + 新游标 cur-new
    expect(ids(list)).toEqual(['m2', 'm9'])
    expect(firstText(list, 'm2')).toBe('二新')

    releaseOlder(pageOf([textMsg('m1', '污染数据')], 'cur-stale')) // 旧翻页晚到
    await older
    expect(ids(list)).toEqual(['m2', 'm9']) // 响应被代次校验整包丢弃（无 m1 污染）
    expect(list.error.value).toBeNull()

    await list.loadMore() // 游标完整性：后续翻页以 cur-new 为准
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      before: 'cur-new',
      limit: 50,
      directory: '/work',
    })
    expect(ids(list)).toEqual(['m0', 'm2', 'm9'])
    expect(list.loadingMore.value).toBe(false)
  })

  it('H1/H4：永不结算的 loadInitial 不锁死 loading——代次切换归还后新 loadInitial 正常、晚到零副作用', async () => {
    let releaseInit!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseInit = resolve)),
      ) // A 永挂
      .mockResolvedValueOnce(pageOf([textMsg('m5', '五')], 'c5')) // 接管恢复首页
      .mockResolvedValueOnce(pageOf([textMsg('m6', '六')])) // 新 loadInitial
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0) // A 在途
    expect(list.loading.value).toBe(true)

    // 直调 retryRecovery（帧驱动路径会被 loading 推迟）：bumpSeq 作废 A 并归还 loading
    const retry = list.retryRecovery()
    await vi.advanceTimersByTimeAsync(0)
    await retry
    expect(list.loading.value).toBe(false) // 闸门已归还（A 永不结算也不占闸）
    expect(ids(list)).toEqual(['m5'])

    releaseInit(pageOf([textMsg('m1', '过期的首页')])) // A 晚到：整包丢弃
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m5']) // 未污染权威快照
    expect(list.loading.value).toBe(false) // stale finally 未触碰闸门（不炸不清）

    await list.loadInitial() // 新 loadInitial 正常（闸门功能完好）
    expect(ids(list)).toEqual(['m6'])
    expect(list.loading.value).toBe(false)
  })

  it('H2：永不结算的恢复不锁死 retryRecovery——代次接管后新恢复完成、晚到零副作用', async () => {
    let releaseOld!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseOld = resolve)),
      ) // 恢复 A 永挂
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二')])) // 接管恢复 C
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // A 在途
    expect(list.recovering.value).toBe(true)

    const retry = list.retryRecovery() // 接管：无重入闸，bumpSeq 作废 A 并归还 recovering
    await vi.advanceTimersByTimeAsync(0)
    await retry
    expect(list.recovering.value).toBe(false)
    expect(ids(list)).toEqual(['m2'])

    releaseOld(pageOf([textMsg('m1', '恢复晚到的污染')])) // A 晚到
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m2']) // 整包丢弃
    expect(list.recovering.value).toBe(false) // stale finally 未误清/未复活标志
    expect(list.error.value).toBeNull()
  })

  it('H5：恢复被 loadInitial 作废后补偿不丢——成功消费 pendingDigest 再刷一次', async () => {
    let releaseRecovery!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')])) // 初始
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseRecovery = resolve)),
      ) // 恢复挂起
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一新')])) // 接管的 loadInitial B
      .mockResolvedValueOnce(pageOf([textMsg('m1', '二新')])) // 补偿 refresh C
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复在途（recovering）
    expect(list.recovering.value).toBe(true)

    list.onDigest(digestOf('sess-1')) // 帧到达 → 定时器
    await vi.advanceTimersByTimeAsync(5_000) // 触发：recovering 在途 → pendingDigest 挂起
    expect(getMessages).toHaveBeenCalledTimes(2) // 无新请求

    const init = list.loadInitial() // B 直接启动（不查 recovering）：作废恢复
    await vi.advanceTimersByTimeAsync(0)
    await init
    expect(firstText(list, 'm1')).toBe('一新')

    releaseRecovery(pageOf([textMsg('m1', '恢复晚到')])) // A 晚到：丢弃
    await vi.advanceTimersByTimeAsync(0)
    expect(firstText(list, 'm1')).toBe('一新') // 未污染

    await vi.advanceTimersByTimeAsync(5_000) // H5：B 成功消费 pendingDigest → 补偿 C
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(firstText(list, 'm1')).toBe('二新')
  })
})

describe('useMessages 权威加载在途守卫（第六轮 F1/F2）', () => {
  it('F1：恢复首页在途 → 用户展开被守卫拒绝零请求 → 恢复落地后展开正常，无 expanded+placeholder 死态', async () => {
    let releaseFirst!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2')])) // 初始骨架
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseFirst = resolve)),
      ) // 恢复首页在途
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m2', '恢复后展开的全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(firstText(list, 'm2')).toBeUndefined() // placeholder 骨架

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复启动：首页在途
    expect(list.recovering.value).toBe(true)

    // 权威加载在途：用户点击展开 → 守卫拒绝（零请求）——「新 /full 先落地
    // 写 expanded+旧列表 → 恢复首页后到覆盖为 skeleton」的死态交错不可发生。
    await list.expandMessage('m2')
    expect(getMessageFull).not.toHaveBeenCalled()
    expect(list.expanding.value.size).toBe(0)
    expect(list.expanded.value.size).toBe(0)

    releaseFirst(pageOf([placeholderMsg('m2')], null)) // 权威首页落地（m2 仍在）
    await vi.advanceTimersByTimeAsync(0)
    expect(list.recovering.value).toBe(false)

    await list.expandMessage('m2') // 恢复完成后展开正常
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(firstText(list, 'm2')).toBe('恢复后展开的全文')
    expect(list.expanded.value.has('m2')).toBe(true) // expanded 与消息体一致：无死态
  })

  it('F1：加载/刷新在途同样拒绝展开（守卫三态全覆盖）', async () => {
    let releaseInit!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseInit = resolve)),
      )
      .mockResolvedValue(pageOf([placeholderMsg('m2')]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m2', '全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0) // loadInitial 在途（loading）
    expect(list.loading.value).toBe(true)
    await list.expandMessage('m2')
    expect(getMessageFull).not.toHaveBeenCalled()
    releaseInit(pageOf([placeholderMsg('m2')]))
    await vi.advanceTimersByTimeAsync(0)
    expect(list.loading.value).toBe(false)
    await list.expandMessage('m2')
    expect(getMessageFull).toHaveBeenCalledTimes(1)
  })

  it('F2：慢刷新（>5s）+ 连续 digest → 不反复作废、不堆积请求，完成后恰好一次补偿刷新', async () => {
    let releaseSlow!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')])) // 初始
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseSlow = resolve)),
      ) // 慢刷新（在途 >5s）
      .mockResolvedValue(pageOf([textMsg('m1', '二新')])) // 补偿刷新
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000) // t=5000：refresh 启动（调用 #2），在途
    expect(list.refreshing.value).toBe(true)
    expect(getMessages).toHaveBeenCalledTimes(2)

    // 在途期间 digest 连续到达（跨多个节流窗）：全部挂 pendingDigest，
    // 不起新 refresh 作废在途者（反饥饿）。
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000) // t=10000：闸门拦下 → pendingDigest
    list.onDigest(digestOf('sess-1'))
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000) // t=15000：同样拦下合并
    expect(getMessages).toHaveBeenCalledTimes(2) // 关键：计数不随 digest 数增长
    expect(list.refreshing.value).toBe(true) // 原 refresh 仍在途（未被作废）

    releaseSlow(pageOf([textMsg('m1', '一新')])) // 慢刷新完成（>10s 后）
    await vi.advanceTimersByTimeAsync(0)
    expect(list.refreshing.value).toBe(false)
    // 结算消费 pendingDigest → 补偿刷新立即调度（wait=0）并在本 tick 内执行
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(firstText(list, 'm1')).toBe('二新')
    await vi.advanceTimersByTimeAsync(10_000) // 无更多堆积/重复
    expect(getMessages).toHaveBeenCalledTimes(3)
  })

  it('F2：resync 升级语义保留——直调 resyncRecovery 仍接管在途 refresh（bumpSeq 作废之）', async () => {
    let releaseSlow!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseSlow = resolve)),
      ) // 慢 refresh（将被升级作废）
      .mockResolvedValue(pageOf([textMsg('m1', '权威')])) // 恢复首页
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000) // refresh 在途（调用 #2）
    expect(list.refreshing.value).toBe(true)

    // 直调恢复入口（retryRecovery → resyncRecovery）：无 refreshing 自查——
    // 有意的权威升级，bumpSeq 即刻作废在途 refresh。
    const retry = list.retryRecovery()
    await vi.advanceTimersByTimeAsync(0)
    await retry
    expect(firstText(list, 'm1')).toBe('权威')
    expect(list.refreshing.value).toBe(false)
    expect(list.recovering.value).toBe(false)

    releaseSlow(pageOf([textMsg('m1', '被作废的刷新结果')])) // 慢 refresh 晚到
    await vi.advanceTimersByTimeAsync(0)
    expect(firstText(list, 'm1')).toBe('权威') // 已被恢复代次作废，未污染
    expect(getMessages).toHaveBeenCalledTimes(3)
  })

  it('F1：帧驱动 resync 不被永不结算的 refresh 无界阻塞——窗口到期即接管完成恢复', async () => {
    let releaseRefresh!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')])) // 初始
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseRefresh = resolve)),
      ) // refresh 永不结算（在途挂起）
      .mockResolvedValue(pageOf([textMsg('m9', '权威首页')], null)) // 恢复请求
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000) // refresh 启动（#2）且永不结算
    expect(list.refreshing.value).toBe(true)

    list.onResync() // 帧驱动权威恢复（pendingAction 升级为 resync）
    await vi.advanceTimersByTimeAsync(5_000) // 窗口到期：接管——不等 refresh 的 finally
    expect(getMessages).toHaveBeenCalledTimes(3) // 初始 + 挂起 refresh + 恢复首页
    expect(ids(list)).toEqual(['m9']) // 权威首页落地
    expect(firstText(list, 'm9')).toBe('权威首页')
    // 闸门终态：接管者 bumpSeq 已归还全部旧闸，恢复结算后无泄漏
    expect(list.refreshing.value).toBe(false)
    expect(list.recovering.value).toBe(false)
    expect(list.loadingMore.value).toBe(false)
    expect(list.loading.value).toBe(false)
    expect(list.error.value).toBeNull()

    await vi.advanceTimersByTimeAsync(5_000) // 合并清理：无补偿性重复刷新
    expect(getMessages).toHaveBeenCalledTimes(3)

    releaseRefresh(pageOf([textMsg('m1', '过期的刷新结果')], 'cur-stale')) // 旧 refresh 晚到
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m9']) // 代次丢弃：无污染
    expect(list.refreshing.value).toBe(false) // stale finally 不触碰闸门（不炸不清）
    expect(list.error.value).toBeNull()
  })

  it('F1：普通 digest 在 refresh 在途时仍合并等待（不提前接管）——反饥饿语义不变', async () => {
    let releaseSlow!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseSlow = resolve)),
      ) // 慢 refresh
      .mockResolvedValueOnce(pageOf([textMsg('m1', '补偿刷新')])) // refresh 结算后的补偿
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(5_000) // refresh 在途
    expect(list.refreshing.value).toBe(true)

    list.onDigest(digestOf('sess-1')) // 窗口内再到达：合并等待（pendingAction=refresh）
    await vi.advanceTimersByTimeAsync(5_000) // 窗口到期：refresh 在途 → 挂 pendingDigest
    expect(getMessages).toHaveBeenCalledTimes(2) // 不接管、不堆积
    expect(list.refreshing.value).toBe(true)

    releaseSlow(pageOf([textMsg('m1', '一新')])) // refresh 结算 → finally 消费补偿
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(firstText(list, 'm1')).toBe('补偿刷新')
    expect(list.refreshing.value).toBe(false)
  })
})

describe('useMessages 恢复接管与代次判定（第八/九轮 F1：gen 追踪替代时间吸收窗）', () => {
  it('永不结算的 recovery 被后续 resync 帧接管：窗口到期 B 启动完成，A 晚到零副作用', async () => {
    let releaseA!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')])) // 初始
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseA = resolve)),
      ) // 恢复 A 永不结算（在途挂起）
      .mockResolvedValue(pageOf([textMsg('m9', '权威首页')], null)) // 接管恢复 B
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // A 启动（#2）且永不结算
    expect(list.recovering.value).toBe(true)

    list.onResync() // 新帧：新代次权威事件（又一次断网重连）
    await vi.advanceTimersByTimeAsync(5_000) // 窗口到期：接管——不等 A 的 finally
    expect(getMessages).toHaveBeenCalledTimes(3) // 初始 + 挂起 A + 恢复 B
    expect(ids(list)).toEqual(['m9']) // B 权威首页落地
    expect(list.recovering.value).toBe(false) // 闸门终态无泄漏
    expect(list.refreshing.value).toBe(false)
    expect(list.loadingMore.value).toBe(false)
    expect(list.loading.value).toBe(false)
    expect(list.error.value).toBeNull()

    releaseA(pageOf([textMsg('m1', '恢复 A 晚到的污染')], 'cur-stale')) // A 晚到
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m9']) // 代次丢弃：无污染
    expect(list.recovering.value).toBe(false) // stale finally 不触碰闸门
    expect(list.error.value).toBeNull()
  })

  it('第九轮 F1：恢复正常完成后到达的 resync 帧 = 新权威事件 → 空闲窗口到期直接执行恢复 B（时间吸收窗已删）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二')])) // 恢复 A 首页
      .mockResolvedValueOnce(pageOf([textMsg('m3', '三')])) // trailing 恢复 B（新帧）
      .mockResolvedValue(pageOf([textMsg('m3', '四')])) // 后续 digest（同 id 新文本 → 替换）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复 A 完成（#2）
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(ids(list)).toEqual(['m2'])
    expect(list.recovering.value).toBe(false)

    list.onResync() // A 结算后到达：无在途 → 正常调度（帧到达时 refreshSeq 已是 A 之后）
    await vi.advanceTimersByTimeAsync(5_000) // 窗口到期 → 空闲态直接 resyncRecovery
    expect(getMessages).toHaveBeenCalledTimes(3) // 恢复 B 必须执行
    expect(ids(list)).toEqual(['m3']) // B 权威落地
    expect(list.recovering.value).toBe(false)

    list.onDigest(digestOf('sess-1')) // digest 路径不受影响
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(4) // 补偿刷新正常
    expect(firstText(list, 'm3')).toBe('四')
  })

  it('第九轮 F1 场景①（Q3 即时语义）：恢复 A 在途（慢）→ 帧到达 → 零延迟接管启动 B；A 晚到响应被作废', async () => {
    let releaseA!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseA = resolve)),
      ) // 恢复 A（慢但在途）
      .mockResolvedValue(pageOf([textMsg('m3', '三')])) // 帧的即时恢复 B
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    await vi.advanceTimersByTimeAsync(0) // Q3：零延迟启动 A（#2，在途）
    expect(list.recovering.value).toBe(true)

    list.onResync() // A 在途时帧到达：Q3 零延迟接管——B 立即启动（bumpSeq 作废 A）
    releaseA(pageOf([textMsg('m2', '二')], null)) // A 响应晚到：代次失配整包丢弃
    await vi.advanceTimersByTimeAsync(0) // B（#3）权威落地
    expect(ids(list)).toEqual(['m3']) // A 陈旧数据不写列表
    expect(list.recovering.value).toBe(false)
    expect(getMessages).toHaveBeenCalledTimes(3) // B 必须执行（帧不丢）
    expect(list.error.value).toBeNull()
    expect(list.recoveryError.value).toBeNull()

    await vi.advanceTimersByTimeAsync(10_000) // B 结算无尾随：无双触发
    expect(getMessages).toHaveBeenCalledTimes(3)
  })

  it('第九轮 F1 场景②（Q3 即时语义）：恢复 A 失败（reject）→ 帧到达 → 零延迟启动 B → B 成功清空 recoveryError（失败恢复不吞帧）', async () => {
    let rejectA!: (e: unknown) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockImplementationOnce(
        () =>
          new Promise<Page<MessageSkeleton>>((_resolve, reject) => (rejectA = reject)),
      ) // 恢复 A（将失败）
      .mockResolvedValueOnce(pageOf([textMsg('m3', '权威首页')], null)) // 帧的即时恢复 B
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    await vi.advanceTimersByTimeAsync(0) // Q3：零延迟启动 A（#2，在途）
    expect(list.recovering.value).toBe(true)

    rejectA(new Error('boom')) // A 失败：recoveryError 置位
    await vi.advanceTimersByTimeAsync(0)
    expect(list.recoveryError.value).not.toBeNull() // A 失败可见
    expect(list.recovering.value).toBe(false)

    list.onResync() // 失败后帧到达：Q3 零延迟启动 B（无需人工重试、不等 5s）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(ids(list)).toEqual(['m3']) // B 权威落地
    expect(list.recoveryError.value).toBeNull() // B 成功清除 A 的失败
    expect(list.recovering.value).toBe(false)
  })

  it('第九轮 F1 场景③（Q3 即时语义）：帧到达 + 直调 retryRecovery → 帧的即时恢复接管直调（重复请求为已接受代价），无第三启', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockResolvedValue(pageOf([textMsg('m2', '权威首页')], null)) // 直调恢复 + 帧恢复（同页）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync() // 帧：Q3 即时恢复 microtask 排队
    const done = list.retryRecovery() // 直调恢复先启动（#2）；帧恢复随后接管（bumpSeq 作废直调）
    await done
    await vi.advanceTimersByTimeAsync(0) // 帧的即时恢复（#3）权威落地
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(ids(list)).toEqual(['m2']) // 权威落地
    expect(list.recovering.value).toBe(false)

    await vi.advanceTimersByTimeAsync(10_000) // 无第三次恢复
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(ids(list)).toEqual(['m2'])
    expect(list.recovering.value).toBe(false)
  })
})

describe('useMessages digest/resync 因果分立（第十轮 F1：gen 因果只覆盖 resync，digest 不被连带丢弃）', () => {
  it('Q3 即时语义：恢复 B 在途（帧驱动）→ digest 到达（B 请求已发出）→ B 结算吸收 resync 帧因果 → digest 因果保留 → 补偿刷新落地（不连带丢弃）', async () => {
    let releaseB!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '初始')])) // #1 初始
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseB = resolve)),
      ) // #2 帧的即时恢复 B（在途）
      .mockResolvedValueOnce(pageOf([textMsg('m1', 'D 的新文本')], null)) // #3 补偿 refresh（含 D）
      .mockResolvedValue(pageOf([textMsg('m1', '不应再有调用')])) // #4+ 若误双发
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync() // 帧 → Q3 零延迟恢复 B 启动（#2 在途）
    await vi.advanceTimersByTimeAsync(0)
    expect(list.recovering.value).toBe(true)

    list.onDigest(digestOf('sess-1')) // digest D 到达：B 请求启动后（gen >= B）——bug 场景：D 无痕即被连带丢弃
    releaseB(pageOf([textMsg('m1', 'B 的旧快照')], null)) // B 返回不含 D 数据的旧快照
    await vi.advanceTimersByTimeAsync(0)
    expect(firstText(list, 'm1')).toBe('B 的旧快照') // B 落地（过渡态）
    expect(list.recovering.value).toBe(false)
    expect(list.recoveryError.value).toBeNull()

    await vi.advanceTimersByTimeAsync(5_000) // resync 帧因果被 B 覆盖（无 trailing 恢复）；D 因果保留 → 补偿 refresh（#3）
    expect(getMessages).toHaveBeenCalledTimes(3) // 初始+B+补偿 refresh：恰一次，无重复恢复
    expect(firstText(list, 'm1')).toBe('D 的新文本') // D 落地 ✓
    expect(list.recovering.value).toBe(false) // 闸门终态全 false
    expect(list.refreshing.value).toBe(false)
    expect(list.loading.value).toBe(false)
    expect(list.loadingMore.value).toBe(false)

    await vi.advanceTimersByTimeAsync(10_000) // 无双补偿/无双恢复
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(firstText(list, 'm1')).toBe('D 的新文本')
  })

  it('反向：digest 先挂 → resync 后到升级（共享定时器）→ 到期接管挂起恢复，结算按恢复语义零丢失、无双发', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '初始')])) // #1 初始
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((): void => {})) // #2 恢复 R 永挂
      .mockResolvedValueOnce(pageOf([textMsg('m1', '权威含 D')], null)) // #3 接管恢复 B（权威，含 D）
      .mockResolvedValue(pageOf([textMsg('m1', '不应再有调用')])) // #4+ 若误双发
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync() // 帧 → 定时器 t=5000
    await vi.advanceTimersByTimeAsync(5_000) // R 启动（#2）永挂
    expect(list.recovering.value).toBe(true)

    list.onDigest(digestOf('sess-1')) // D 到达（R 在途，gen=2）：pendingAction='refresh'，定时器 t=10000
    list.onResync() // F2 后到升级 pendingAction='resync'（定时器共享合并）
    await vi.advanceTimersByTimeAsync(5_000) // t=10000 到期：接管分支 → 恢复 B（#3）
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(firstText(list, 'm1')).toBe('权威含 D') // 恢复语义执行（非普通 refresh），D 随 B 落地
    expect(list.recovering.value).toBe(false)

    await vi.advanceTimersByTimeAsync(10_000) // B 结算吸收旧 digest 因果（gen2<3）：无补偿 refresh、无重复
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(firstText(list, 'm1')).toBe('权威含 D')
    expect(list.recovering.value).toBe(false)
    expect(list.refreshing.value).toBe(false)
  })
})

describe('useMessages P6 auxiliary 退避（Retry-After 期间不自动重发）', () => {
  function aux503(retryAfter = 120): ApiError {
    return new ApiError({
      code: 'auxiliary_unavailable',
      message: 'auxiliary projection unavailable',
      httpStatus: 503,
      retryAfterSeconds: retryAfter,
    })
  }

  it('P6-B1：tick 差分 503 auxiliary_unavailable → Retry-After 窗口内 tick 不重发；到期恢复差分', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
      .mockRejectedValueOnce(aux503(120)) // #2 tick 差分 503（Retry-After: 120s）
      .mockResolvedValueOnce(deltaPage([textMsg('m2', '二')], [], 't2')) // #3 到期后恢复
    setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000) // t=60s：tick 差分 → 503
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't1',
    })

    await vi.advanceTimersByTimeAsync(60_000) // t=120s：仍在退避（至 t=180s）→ tick 静默
    expect(getMessages).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(60_000) // t=180s：到期 → tick 恢复差分（since 保留）
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't1',
    })
  })

  it('P6-B2：退避窗口内 digest 不触发自动请求；到期后合并为一次全量刷新', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
      .mockRejectedValueOnce(aux503(130)) // #2 触发退避（经 refresh 失败；至 t=130s）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('m9', '九')], 't2')) // #3 到期后全量
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    // 用户显式 refresh 失败（503）→ 进入退避（至 t=130s）
    list.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    // 退避窗口内 digest 到达 → pending 保留但不自动重发（0 新请求）
    list.onDigest(digestOf('sess-1'))
    await vi.advanceTimersByTimeAsync(60_000) // t=60s：tick 亦被退避门拦下
    expect(getMessages).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000) // t=120s：仍在退避（130>120）
    expect(getMessages).toHaveBeenCalledTimes(2)

    // 到期（t=130s）→ 一次全量刷新（F1 因果保留：pending 动作延后执行）
    await vi.advanceTimersByTimeAsync(15_000)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
    })
    expect(ids(list)).toEqual(['m1', 'm9'])
  })

  it('P6-B3：成功读取清零退避——503 后一次成功 refresh，下个 tick 正常差分', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
      .mockRejectedValueOnce(aux503(120)) // #2 refresh 失败（退避至 t=120s）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1b')) // #3 用户再 refresh 成功 → 清零
      .mockResolvedValueOnce(deltaPage([], [], 't1c')) // #4 tick 差分恢复
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    list.refresh() // 成功（adoptTokenFromFullPage → clearAuxBackoff）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(60_000) // t=60s：退避已清 → tick 正常差分
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't1b',
    })
  })

  it('P6-B4（终轮 BLOCK②）：在途差分 503 后 finally 尾随不绕过退避——窗口内 0 新请求，到期一次全量重建', async () => {
    // 复现时序：差分 A 在途 → digest 置 pendingDelta → A 拒绝 auxiliary 503/Retry-After=120
    // → catch 置退避+回 SYNCED → finally 尾随须走退避感知分发（旧实现 SYNCED 即
    // 立即 void fetchDelta() 绕过 inAuxBackoff → 窗口内续发，持续 digest + 快速
    // 503 可成连续重试链）。
    let rejectA!: (err: unknown) => void
    const holdA = new Promise<MessagesPage>((_, reject) => {
      rejectA = reject
    })
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 loadInitial
      .mockImplementationOnce(() => holdA) // #2 差分 A（在途，手动拒绝）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('m2', '二')], 't9')) // #3 到期全量
      .mockResolvedValueOnce(deltaPage([], [], 't9b')) // #4 退避清零后下个 tick 差分
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    // 在 t=5s 发起差分并拒绝（窗口 5s→125s，落在 60s tick 刻度之间——精确
    // 对齐刻度会让到期 F1 与 tick 同帧竞跑，tick 先行会以 since 续差分而非全量）。
    await vi.advanceTimersByTimeAsync(5_000)
    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 7 }) // 差分 A 启动
    list.onDigest({ ...digestOf('sess-1'), messagesRevision: 8 }) // 在途 → pendingDelta
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't1',
    })

    rejectA(aux503(120)) // A 失败：catch 置退避（至 t=125s）+ deltaFailCount=1 → SYNCED
    await vi.advanceTimersByTimeAsync(0) // finally：尾随经退避感知分发（旧实现此处即第 3 发）
    expect(getMessages).toHaveBeenCalledTimes(2) // Retry-After 窗口内请求数不增加

    await vi.advanceTimersByTimeAsync(55_000) // t=60s：tick 亦被退避门拦下
    expect(getMessages).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(59_000) // t=119s：仍在窗口
    expect(getMessages).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5_000) // t=124s：仍差 1s
    expect(getMessages).toHaveBeenCalledTimes(2)

    // 到期（t=125s）→ 恰好一次无 since 的全量请求
    await vi.advanceTimersByTimeAsync(1_000)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
    expect(ids(list)).toEqual(['m1', 'm2'])

    // 全量成功 → adoptTokenFromFullPage：新 nextSince 采用 + 退避清零 → 下个 tick 恢复差分
    await vi.advanceTimersByTimeAsync(60_000) // 含 t=180s tick
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't9',
    })
  })
})

describe('useMessages T5 兜底 tick（Phase C：三态分发，盲全量轮询已删）', () => {
  it('T5-C1 三态分发：SYNCED→差分（since）；NO_TOKEN→空转；DEGRADED→全量', async () => {
    // SYNCED：token 在手 → tick 差分（空增量零成本）
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '你好'), textMsg('m2', '再见')], 't1')) // #1 loadInitial
      .mockResolvedValueOnce(deltaPage([textMsg('m3', '三')], [], 't2')) // #2 tick 差分
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      limit: 50,
      directory: '/work',
      since: 't1',
    })
    expect(ids(list)).toEqual(['m1', 'm2', 'm3'])
    expect(list.refreshing.value).toBe(false) // 差分不占权威闸门
  })

  it('T5-C1b：hidden 页签 tick 不跑；回前台恢复', async () => {
    const visSpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      vi.mocked(getMessages)
        .mockReset()
        .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1
      setup()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(60_000) // hidden：tick 直接 return
      expect(getMessages).toHaveBeenCalledTimes(1)

      visSpy.mockReturnValue('visible')
      vi.mocked(getMessages).mockResolvedValueOnce(deltaPage([], [], 't2'))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(getMessages).toHaveBeenCalledTimes(2) // 可见 → tick 差分
      expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
        limit: 50,
        directory: '/work',
        since: 't1',
      })
    } finally {
      visSpy.mockRestore()
    }
  })

  it('T5-C1c 回归锁：无 token 无 digest → 拨 120s 零全量请求（盲轮询反模式已删）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '你好')])) // #1 loadInitial（无 nextSince → NO_TOKEN）
    setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(120_000) // NO_TOKEN：tick 空转（SSE 重连 resync 是恢复出口）
    expect(getMessages).toHaveBeenCalledTimes(1) // 锁死：不再有旧 catchUpPoll 的无条件全量
  })

  it('T5-C2a：会话切换→清 timer；新会话 60s tick 针对新 sid 差分', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '会话A')], 't-a')) // #1 sess-a loadInitial
    const { sidRef, list } = setup('sess-a')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    vi.mocked(getMessages).mockReset()
    vi.mocked(getMessages)
      .mockResolvedValueOnce(fullPage([textMsg('m2', '会话B')], 't-b')) // #2 新会话 loadInitial
      .mockResolvedValueOnce(deltaPage([], [], 't-b2')) // #3 新会话 tick 差分
    sidRef.value = 'sess-b'
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(ids(list)).toEqual(['m2'])

    await vi.advanceTimersByTimeAsync(60_000) // 从新会话加载点重新计时
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-b', {
      limit: 50,
      directory: '/work',
      since: 't-b',
    })
  })

  it('T5-C2b：组件卸载→清 timer（SYNCED 态也零请求）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '你好')], 't1')) // #1 loadInitial（带 token）
    setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    scope?.stop()
    scope = null

    vi.mocked(getMessages).mockReset()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(getMessages).not.toHaveBeenCalled() // timer 已清：SYNCED 也无 tick
  })

  it('T5-C2c：onResync→全量重拉一次（不走差分）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '初始')], 't1')) // #1 loadInitial
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(ids(list)).toEqual(['m1'])

    vi.mocked(getMessages).mockResolvedValueOnce(fullPage([textMsg('m2', '权威重拉')], 't9')) // #2 resyncRecovery
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 节流窗口后恢复启动
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
    expect(vi.mocked(getMessages).mock.lastCall?.[1]).not.toHaveProperty('since') // resync 恒全量
    expect(ids(list)).toEqual(['m2'])
    expect(list.recovering.value).toBe(false)
  })
})

describe('useMessages Q1 question barrier（question-sync 批次 Q1）', () => {
  it('asked → 即时全量首页读（无 since）；barrier 前在途 loadMore 响应按代次丢弃、游标不被旧翻页改写、可重翻', async () => {
    let releaseOlder!: (p: MessagesPage) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m2', '新')], 't1', 'cur-1')) // #1 loadInitial
      .mockImplementationOnce(
        () => new Promise<MessagesPage>((resolve) => (releaseOlder = resolve)), // #2 loadMore 在途
      )
      .mockResolvedValueOnce(fullPage([textMsg('m1', '更'), textMsg('m2', '新')], 't2', 'cur-2')) // #3 barrier 全量
      .mockResolvedValueOnce(fullPage([textMsg('m0', '旧')], 't3', null)) // #4 重翻
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.hasMore.value).toBe(true)
    void list.loadMore() // #2 在途（捕获 barrier 前代次）
    list.syncAfterBarrier('question', undefined, 'q1') // barrier：bumpSeq 作废 #2
    await vi.advanceTimersByTimeAsync(0) // #3 落地
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' }) // 全量：无 since/before
    expect(ids(list)).toEqual(['m1', 'm2'])
    expect(list.hasMore.value).toBe(true) // barrier 首页游标生效（cur-2）
    releaseOlder(fullPage([textMsg('m-stale', '迟到')], 't-late', 'cur-late')) // 旧翻页晚到
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'm2']) // 整包丢弃：不前插、不改游标
    expect(list.hasMore.value).toBe(true)
    await list.loadMore() // 可重翻：以 barrier 后游标重新翻页
    expect(ids(list)).toEqual(['m0', 'm1', 'm2'])
    expect(list.hasMore.value).toBe(false)
    // rev-1 建议 1 真锁：重翻请求必以 barrier 后游标 cur-2 为 before
    //（旧翻页的 cur-late 不得污染游标——两者 hasMore 同为 true，仅计数锁不住）。
    expect(vi.mocked(getMessages).mock.lastCall?.[1]).toMatchObject({ before: 'cur-2' })
  })

  it('barrier × 在途差分：bumpSeq 作废差分（晚到响应整包丢弃），token 以全量页为准重落 SYNCED（digest 再走差分）', async () => {
    let releaseDelta!: (p: MessagesPage) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init（SYNCED, token t1）
      .mockImplementationOnce(
        () => new Promise<MessagesPage>((resolve) => (releaseDelta = resolve)), // #2 差分在途
      )
      .mockResolvedValueOnce(fullPage([textMsg('m1', '二新'), textMsg('live-1', '答')], 't2')) // #3 barrier 全量（含 hint）
      .mockResolvedValueOnce(deltaPage([textMsg('m3', '三')], [], 't3')) // #4 恢复后的差分
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 'sess-1', messagesRevision: 2 }) // SYNCED → 差分 #2 在途
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'live-1', 'q1') // #3：bumpSeq 作废差分
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'live-1'])
    releaseDelta(deltaPage([textMsg('m-late', '迟到')], [], 't-late')) // 晚到差分
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'live-1']) // 整包丢弃
    list.onDigest({ sessionID: 'sess-1', messagesRevision: 3 }) // token 重落 SYNCED → 差分
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work', since: 't2' })
    expect(ids(list)).toEqual(['m1', 'live-1', 'm3'])
  })

  it('重复 asked（同 questionID）→ 去重合并为一次 barrier 读', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(fullPage([textMsg('m1', '一')], 't1'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0) // #1 init
    list.syncAfterBarrier('question', undefined, 'q1')
    await vi.advanceTimersByTimeAsync(0) // #2 barrier
    list.syncAfterBarrier('question', undefined, 'q1') // 去重：不再读
    list.syncAfterBarrier('question', undefined, 'q1')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('无 hint（无 live messageID）→ 单次读取、不重试、不置 barrierPending（tick 仍走差分）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't2')) // #2 barrier 单读
      .mockResolvedValueOnce(deltaPage([], [], 't3')) // #3 tick 差分（证明未置 barrierPending）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', undefined, 'q2')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000) // tick：SYNCED → 差分（而非全量兜底）
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work', since: 't2' })
  })

  it('fresh 不含 hint ID → 500ms/2s 退避重试 2 次 → 耗尽置 barrierPending → fallbackTick 全量 refresh（非差分）→ 成功后清除恢复差分', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't2')) // #2 barrier 尝试 1（缺 hint）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't3')) // #3 重试 1
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't4')) // #4 重试 2 → 耗尽
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('live-1', '答')], 't5')) // #5 tick 全量（含 hint）
      .mockResolvedValueOnce(deltaPage([textMsg('m3', '三')], [], 't6')) // #6 恢复后的差分
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)
    list.syncAfterBarrier('question', 'live-1', 'q1')
    await vi.advanceTimersByTimeAsync(0) // 尝试 1
    expect(getMessages).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(500) // 重试 1（500ms 梯）
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(2_000) // 重试 2（2s 梯）→ 耗尽 → barrierPending
    expect(getMessages).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(5_000) // 耗尽后不再自动读（等 tick 兜底）
    expect(getMessages).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(60_000) // tick：barrierPending → 全量 refresh（含 hint → adopt 清除）
    expect(getMessages).toHaveBeenCalledTimes(5)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' }) // 全量：无 since
    expect(ids(list)).toEqual(['m1', 'live-1'])
    await vi.advanceTimersByTimeAsync(60_000) // 下个 tick：已清除 → SYNCED 差分
    expect(getMessages).toHaveBeenCalledTimes(6)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work', since: 't5' })
  })

  it('auxiliary 退避窗内的 barrier 重试延迟到窗口结束（Retry-After 优先于 500ms 基础梯）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockRejectedValueOnce(
        new ApiError({
          code: 'auxiliary_unavailable',
          message: 'aux 不可用',
          httpStatus: 503,
          retryAfterSeconds: 2,
        }), // #2 barrier 尝试 1 失败 → noteAuxBackoff（RA=2s）
      )
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('live-1', '答')], 't2')) // #3 重试成功（含 hint）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'live-1', 'q1')
    await vi.advanceTimersByTimeAsync(0) // 尝试 1 失败：重试延迟 max(500, 2000)=2s
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(list.error.value).not.toBeNull()
    await vi.advanceTimersByTimeAsync(1_999)
    expect(getMessages).toHaveBeenCalledTimes(2) // 退避窗内不重发
    await vi.advanceTimersByTimeAsync(1)
    expect(getMessages).toHaveBeenCalledTimes(3) // 窗口结束 → 重试
    expect(ids(list)).toEqual(['m1', 'live-1'])
  })

  it('pendingResync 在途/挂起 → barrier 挂起；resync 失败（recoveryError）→ barrier 仍经 consumePending 补发', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '初始')], 't1')) // #1 init
      .mockRejectedValueOnce(new Error('恢复失败')) // #2 resyncRecovery 失败
      .mockResolvedValueOnce(fullPage([textMsg('m1', '新'), textMsg('live-1', '答')], 't2')) // #3 barrier 补发读
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onResync() // Q3：零延迟 resync（microtask 合并；同步段置 pendingAction='resync' 对 barrier 入口可见）
    list.syncAfterBarrier('question', 'live-1', 'q1') // 挂起（pendingAction==='resync'）
    await vi.advanceTimersByTimeAsync(0) // resync 即时启动即失败 → consumePending('resync') → barrier 仍补发
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(5_000) // 无重复调度
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(list.recoveryError.value).not.toBeNull() // 失败事实保留（重试走 retryRecovery）
    expect(ids(list)).toEqual(['m1', 'live-1']) // 权威行已含 live 终稿（barrier 生效）
  })

  it('终态帧 → 登记逐键删（同 qid 可再触发）；切会话 → 登记清空', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', 'a')], 't1')) // #1 init sess-1
      .mockResolvedValueOnce(fullPage([textMsg('m1', 'a')], 't2')) // #2 barrier q1
      .mockResolvedValueOnce(fullPage([textMsg('m1', 'a')], 't3')) // #3 终态后同 qid 再触发
      .mockResolvedValueOnce(fullPage([textMsg('m2', 'b')], 'tb')) // #4 sess-b 冷启动
      .mockResolvedValueOnce(fullPage([textMsg('m1', 'a')], 't4')) // #5 切回 sess-1 冷启动
      .mockResolvedValueOnce(fullPage([textMsg('m1', 'a')], 't5')) // #6 barrier（登记已清 → 可再触发）
    const { sidRef, list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', undefined, 'q1') // #2
    list.syncAfterBarrier('question', undefined, 'q1') // 去重
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
    list.onQuestionSettled('sess-1', 'q1') // 终态（question.replied/rejected）：删键
    list.syncAfterBarrier('question', undefined, 'q1')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    sidRef.value = 'sess-b' // 切会话 → resetForNewSession 清空登记
    await vi.advanceTimersByTimeAsync(0)
    sidRef.value = 'sess-1' // 切回
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', undefined, 'q1')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(6)
    expect(vi.mocked(getMessages).mock.lastCall?.[0]).toBe('sess-1')
  })
})

describe('useMessages Q1 rev-1 评审修复（BLOCK 1/2 + 建议）', () => {
  it('BLOCK1：barrier 到达时已在 aux Retry-After 窗口内 → 首次请求也延迟到窗口结束（不绕过）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockRejectedValueOnce(
        new ApiError({
          code: 'auxiliary_unavailable',
          message: 'aux 不可用',
          httpStatus: 503,
          retryAfterSeconds: 2,
        }), // #2 refresh 失败 → 建立 2s Retry-After 窗口
      )
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('live-1', '答')], 't2')) // #3 barrier 首读（窗口到期后）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.refresh() // #2 → noteAuxBackoff(RA=2s)
    expect(list.error.value).not.toBeNull()
    list.syncAfterBarrier('question', 'live-1', 'q1') // 窗口内到达：attempt 0 也须等待
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // 窗口内零 barrier 请求
    await vi.advanceTimersByTimeAsync(1_999)
    expect(getMessages).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(getMessages).toHaveBeenCalledTimes(3) // 到期 → 首次全量请求
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
    expect(ids(list)).toEqual(['m1', 'live-1'])
  })

  it('BLOCK2：barrier 请求在途 → resync 接管并失败 → barrier 仍补发（seq 失配按来源转存；结算点已过则立即重启）', async () => {
    let releaseBarrier!: (p: MessagesPage) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockImplementationOnce(
        () => new Promise<MessagesPage>((resolve) => (releaseBarrier = resolve)), // #2 barrier 在途（seq=2）
      )
      .mockRejectedValueOnce(new Error('恢复失败')) // #3 resync 接管（seq=3）后失败
      .mockResolvedValueOnce(fullPage([textMsg('m1', '新'), textMsg('live-1', '答')], 't2')) // #4 barrier 补发成功
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'live-1', 'q1') // 链 A：#2 在途
    list.onResync() // 挂起 resync（5s trailing）
    await vi.advanceTimersByTimeAsync(5_000) // fireDigestTimer 见 refreshing 在途 → takeover resyncRecovery → #3 失败 → consumePending('resync')（无 barrier 可补——A 未返回）
    expect(list.recoveryError.value).not.toBeNull()
    expect(getMessages).toHaveBeenCalledTimes(3)
    releaseBarrier(fullPage([textMsg('m1', '一')], 'tX')) // A 返回：seq 失配（因 resync）→ 转存分派；resync 已结算 → 立即重启补发
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4) // #4 补发（含 hint → 满足）
    expect(ids(list)).toEqual(['m1', 'live-1'])
    expect(list.recoveryError.value).not.toBeNull() // 恢复失败事实保留（重试走 retryRecovery）
    expect(vi.mocked(getMessages).mock.calls[3]?.[1]).not.toHaveProperty('since') // 补发恒全量
  })

  it('BLOCK2：barrier 重试等待中 → resync 接管 → 等待醒来让位转存，不反向作废恢复（resync 请求不被 barrier 的 bumpSeq 作废）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't2')) // #2 barrier 尝试 1（缺 hint）→ 重试 sleep(500ms)
      .mockResolvedValueOnce(fullPage([textMsg('m1', '恢复'), textMsg('live-1', '答')], 't3')) // #3 resync 全量恢复成功
      .mockResolvedValueOnce(fullPage([textMsg('m1', '恢复'), textMsg('live-1', '答')], 't4')) // #4 resync 结算点补发 barrier（成功失败同规）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'live-1', 'q1') // 尝试 1 立即（#2 缺 hint → sleep）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
    list.onResync() // 重试 sleep 中到达 resync（Q3：零延迟启动恢复）
    await vi.advanceTimersByTimeAsync(500) // t=500：恢复（#3）启动+成功结算；sleep 醒 → seq 失配 → 转存让位 → 立即补发（#4）
    expect(getMessages).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(4_500) // 无重复
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(ids(list)).toEqual(['m1', 'live-1']) // #3 恢复内容已落地（未被 barrier 作废）
    expect(list.recoveryError.value).toBeNull()
    expect(list.recovering.value).toBe(false)
    expect(vi.mocked(getMessages).mock.calls[2]?.[1]).not.toHaveProperty('since') // #3 为 resync 全量
  })

  it('建议2：新 barrier 接管重试中的旧链 → 旧链睡眠被取消后静默终止，不再发请求（chain 失配不转存）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't2')) // #2 旧链尝试 1（缺 hint）→ sleep(500ms)
      .mockResolvedValueOnce(fullPage([textMsg('live-9', '答9')], 't3')) // #3 新链（含自己的 hint）→ 完成
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'live-1', 'q1') // 旧链：#2 缺 hint → sleep
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'live-9', 'q9') // 新 barrier（新 qid 不去重）→ 取消旧 sleep + 新链立即读
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(ids(list)).toEqual(['m1', 'live-9']) // 新链权威页落地（锚点合并保留旧消息）
    await vi.advanceTimersByTimeAsync(2_500) // 旧链 500ms/2s 梯全部过点 → 静默终止零请求
    expect(getMessages).toHaveBeenCalledTimes(3)
  })
})

describe('useMessages Q1 复审修复（退避等待循环重读 + 转存不立即补发）', () => {
  it('BLOCK：等待中 Retry-After 被显式操作延长 → 旧截止点零请求，按最新截止才发首次请求', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockRejectedValueOnce(
        new ApiError({
          code: 'auxiliary_unavailable',
          message: 'aux 不可用',
          httpStatus: 503,
          retryAfterSeconds: 2,
        }), // #2 refresh 失败 → 建立 2s 退避窗
      )
      .mockRejectedValueOnce(
        new ApiError({
          code: 'auxiliary_unavailable',
          message: 'aux 仍不可用',
          httpStatus: 503,
          retryAfterSeconds: 5,
        }), // #3 t=1s 显式 refresh（用户操作不受退避限）→ 延长窗口至 t=6s
      )
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('live-1', '答')], 't2')) // #4 barrier 首读（t=6s 到期后）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.refresh() // #2 → auxBackoffUntil = t+2s
    list.syncAfterBarrier('question', 'live-1', 'q1') // attempt 0 等待旧截止 t=2s
    await vi.advanceTimersByTimeAsync(1_000) // t=1s
    await list.refresh() // #3 显式操作 → noteAuxBackoff(RA=5s) → 截止延长到 t=6s
    await vi.advanceTimersByTimeAsync(1_000) // t=2s：旧截止唤醒 → 循环重读 → 续等 4s
    expect(getMessages).toHaveBeenCalledTimes(3) // 关键：旧截止点零 barrier 请求
    await vi.advanceTimersByTimeAsync(3_999) // t=5.999s
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1) // t=6s：最新截止到 → 首次全量请求
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
    expect(ids(list)).toEqual(['m1', 'live-1'])
  })

  it('建议：recovering=true 时释放被接管的 barrier → 只转存 pendingBarrier 不立即请求；resync 结算后恰好补发一次', async () => {
    let releaseBarrier!: (p: MessagesPage) => void
    let releaseResync!: (p: MessagesPage) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockImplementationOnce(
        () => new Promise<MessagesPage>((resolve) => (releaseBarrier = resolve)), // #2 barrier 在途（被 #3 作废）
      )
      .mockImplementationOnce(
        () => new Promise<MessagesPage>((resolve) => (releaseResync = resolve)), // #3 resync 恢复在途（held）
      )
      .mockResolvedValueOnce(fullPage([textMsg('m1', '新'), textMsg('live-1', '答')], 't2')) // #4 结算点补发（恰好一次）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'live-1', 'q1') // 链 A：#2 在途
    list.onResync() // 挂起 resync
    await vi.advanceTimersByTimeAsync(5_000) // fireDigestTimer 见 refreshing 在途 → takeover resyncRecovery → #3（recovering=true）
    expect(list.recovering.value).toBe(true)
    releaseBarrier(fullPage([textMsg('m1', '一')], 'tX')) // A 返回：seq 失配（因 resync）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // 只转存，零立即请求（#4 未提前）
    expect(list.recovering.value).toBe(true) // 恢复仍在途（未被 barrier 反向作废）
    releaseResync(fullPage([textMsg('m1', '恢复'), textMsg('live-1', '答')], 't3')) // 恢复成功 → 结算点补发 #4
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4) // 恰好补发一次
    expect(vi.mocked(getMessages).mock.calls[3]?.[1]).not.toHaveProperty('since') // 补发恒全量
    await vi.advanceTimersByTimeAsync(2_500) // 重试梯全过点：hint 已落地 → 不再多发
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(ids(list)).toEqual(['m1', 'live-1'])
    expect(list.recovering.value).toBe(false)
    expect(list.recoveryError.value).toBeNull()
  })
})

describe('useMessages rev-1 BLOCK3（barrier hint 继承——结构性仲裁合并）', () => {
  it('带 hint barrier 等待中到达无 hint question → 替代链继承 hint 续梯 + 耗尽兜底全量', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockImplementation(async () => fullPage([textMsg('m1', '一')], 't2')) // 后续恒缺 lm-live
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'lm-live', 'q-ml-1') // 首读缺 hint → 进 500ms 等待
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    // question 无 hint（live 已被 continuity resync 清空——两 SSE 通道无顺序保证）
    // → 继承 lm-live：替代链立即读（首读零延迟），不降级为无 hint 单读
    list.syncAfterBarrier('question', undefined, 'q1')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    // 替代链携 hint：重试梯两档续行
    await vi.advanceTimersByTimeAsync(500)
    expect(getMessages).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getMessages).toHaveBeenCalledTimes(5)
    // 梯耗尽 → barrierPending：60s 兜底 tick 发全量 refresh（无 since）
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getMessages).toHaveBeenCalledTimes(6)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })
  })

  it('hint 落地确认 → 继承源终结：后续无 hint barrier 恢复单读不重试', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('lm-live', '终稿')], 't2')) // #2 barrier（hint 落地）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't3')) // #3 后续无 hint question 单读
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'lm-live', 'q-ml-2')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // hint 落地 → 链结束、继承源清

    // 之后的跨端 question（无 live 无冻结）→ 不再继承 → 单读不重试
    list.syncAfterBarrier('question', undefined, 'q2')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(2_500) // 重试梯全过点：无 hint 无梯
    expect(getMessages).toHaveBeenCalledTimes(3)
  })
})

describe('useMessages rev-2（权威证据带来源 IDs + hint 继承生命周期收敛）', () => {
  it('BLOCK1：refresh 响应不含旧 MID 时 freshIds 以响应为准（merge 后 membership 保留旧行 ≠ 权威证据）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('lm1', '断流前骨架'), textMsg('m0', '旧消息')])) // #1 init：旧列表已含 lm1
      .mockResolvedValueOnce(pageOf([textMsg('m9', '新权威消息')])) // #2 refresh 响应：不含 lm1
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const genBefore = list.authorityWrite.value?.generation ?? 0
    expect(list.authorityWrite.value?.freshIds.has('lm1')).toBe(true) // init 响应确含 lm1（来源真实）

    await list.refresh()
    await vi.advanceTimersByTimeAsync(0)
    // merge 语义：旧 lm1 骨架行保留在列表（membership 假阳性源）
    expect(list.messages.value.some((m) => m.info?.['id'] === 'lm1')).toBe(true)
    // 证据以本次响应为准：generation 前进 + freshIds={m9} 不含 lm1
    expect((list.authorityWrite.value?.generation ?? 0)).toBeGreaterThan(genBefore)
    expect(list.authorityWrite.value?.freshIds.has('lm1')).toBe(false)
    expect(list.authorityWrite.value?.freshIds.has('m9')).toBe(true)
  })

  it('BLOCK2：重试梯耗尽 → 60s 兜底全量成功结算 requirement → 继承源终结，后续无 hint barrier 单读不重试', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockImplementation(async () => fullPage([textMsg('m1', '一')], 't2')) // 后续恒缺 lm-live
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'lm-live', 'q-ml-3')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // 首读缺 hint → 进梯
    await vi.advanceTimersByTimeAsync(500)
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getMessages).toHaveBeenCalledTimes(4) // 梯耗尽 → barrierPending

    // 60s 兜底 tick 全量 refresh 成功 → adoptTokenFromFullPage 结算 requirement
    //（barrierPendingHint === activeBarrierHint → 继承源配对清理）
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getMessages).toHaveBeenCalledTimes(5)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/work' })

    // 继承源已终结：后续无 hint question 不再继承过期 MID → 单读不重试
    list.syncAfterBarrier('question', undefined, 'q-x')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(6)
    await vi.advanceTimersByTimeAsync(2_500) // 梯全过点：无继承 → 无新请求
    expect(getMessages).toHaveBeenCalledTimes(6)
  })

  it('BLOCK2：retireBarrierHint(mid) 终结继承源（在途链自带 hint 爬梯至耗尽，文档化行为）；异 MID retire 无操作', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockImplementation(async () => fullPage([textMsg('m1', '一')], 't2')) // 后续恒缺 lm-live
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.syncAfterBarrier('question', 'lm-live', 'q-ml-4') // 首读缺 hint → 进 500ms 等待
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    // rev-3 建议：两次 retire 之间插入无 hint barrier 探针——异 MID retire 后
    // 继承源必须仍然存活（探针继承 lm-live 进入重试梯），证明第一次 retire 真
    // no-op（否则探针只单读，500ms 后无新请求）。
    list.retireBarrierHint('lm-other') // 异 MID：无操作
    list.syncAfterBarrier('question', undefined, 'q-probe') // 探针链接管：继承 lm-live
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // 探针首读（attempt 0 无延迟）
    await vi.advanceTimersByTimeAsync(500)
    expect(getMessages).toHaveBeenCalledTimes(4) // 探针爬梯 → 继承存续的证明

    list.retireBarrierHint('lm-live') // frozen 清除路径（removed/异 mid snapshot/切换/close）

    // 在途探针链不被取消：自带 hintMessageID 爬完最后一档至耗尽
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getMessages).toHaveBeenCalledTimes(5)

    // 继承源已终结 → 无 hint question 单读不重试
    list.syncAfterBarrier('question', undefined, 'q-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(6)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(getMessages).toHaveBeenCalledTimes(6)
  })

  it('BLOCK2：挂起的 pendingBarrier 被 retire → hint 剥离但补发语义保留（resync 结算后单次读，不爬梯）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementation(async () => fullPage([textMsg('m1', '一')], 't1')) // 恒同页（无 lm-live）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    list.onResync() // Q3：零延迟恢复 microtask 排队（同步段置 pendingAction='resync'）
    list.syncAfterBarrier('question', 'lm-live', 'q-ml-5') // 挂起：pendingBarrier={question, lm-live}
    list.retireBarrierHint('lm-live') // 挂起窗口内（分发前）retire：hint 剥离、补发保留
    await vi.advanceTimersByTimeAsync(0) // 恢复（#2）启动+结算 → consumePending('resync') → 补发 barrier（#3，无 hint → 单读）
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(2_500) // 梯全过点：hint 已剥离 → 不爬梯
    expect(getMessages).toHaveBeenCalledTimes(3)
  })
})

describe('useMessages rev-3（证据携带请求发起代次 + hint 所有权 ownerGen 隔离）', () => {
  it('BLOCK1（单元）：冻结前发起的在途请求落地发布旧 requestSeq，post-freeze 新读发布新 requestSeq', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.authorityRequestSeq.value).toBeGreaterThan(0) // init 已 bump

    let resolveA!: (page: MessagesPage) => void
    vi.mocked(getMessages)
      .mockImplementationOnce(() => new Promise<MessagesPage>((res) => { resolveA = res }))
      .mockImplementation(async () => fullPage([textMsg('m9', '九')], 't3')) // 后续正常页
    const refreshP = list.refresh() // A 发起（held；requestSeq = 发起水位）
    await vi.advanceTimersByTimeAsync(0)
    const watermark = list.authorityRequestSeq.value
    resolveA(fullPage([textMsg('m9', '九')], 't2'))
    await refreshP
    // 在途旧请求落地：证据携带**发起代次**（== 发起时水位）——冻结场景下
    // 该值 ≤ 冻结基线 → 不构成 post-freeze 证据。
    expect(list.authorityWrite.value?.requestSeq).toBe(watermark)

    await list.refresh() // 之后发起的新读：发起代次前进（> 水位 → post-freeze 证据）
    expect(list.authorityWrite.value?.requestSeq).toBeGreaterThan(watermark)
  })

  it('BLOCK2：A 耗尽留 pending{X} → B 继承首读缺 X 不被旧 pending 结算误清 → C/D 接管仍继承 X（ownerGen 隔离）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockImplementation(async () => fullPage([textMsg('m1', '一')], 't2')) // 后续恒缺 X
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    // A：验证 X 的带 hint barrier，三读耗尽 → barrierPending + pending{X, ownerA}
    list.syncAfterBarrier('question', 'lm-x', 'q-ml-6')
    await vi.advanceTimersByTimeAsync(0) // #2 首读 miss → 500ms
    await vi.advanceTimersByTimeAsync(500) // #3 miss → 2s
    await vi.advanceTimersByTimeAsync(2_000) // #4 miss → 耗尽
    expect(getMessages).toHaveBeenCalledTimes(4)

    // B：无 hint question 继承 X（ownerGen 更新为 B）。首读 miss 落地时旧
    // pending{X, ownerA} 结算——ownerGen 不配对 → B 的 activeHint 存续
    //（rev-2 按 MID 相等误清 → B 休眠期间 C 到达已无法继承）。
    list.syncAfterBarrier('question', undefined, 'q-b')
    await vi.advanceTimersByTimeAsync(0) // #5 B 首读 miss → 休眠 500ms
    expect(getMessages).toHaveBeenCalledTimes(5)

    // C：B 休眠期间到达 → B 静默让位（chain 失配哨点）；C 仍继承 X。
    list.syncAfterBarrier('question', undefined, 'q-c')
    await vi.advanceTimersByTimeAsync(0) // #6 C 首读 miss → 500ms
    expect(getMessages).toHaveBeenCalledTimes(6)
    await vi.advanceTimersByTimeAsync(500) // #7 C 梯第二档（继承链存续的证明）
    expect(getMessages).toHaveBeenCalledTimes(7)
    await vi.advanceTimersByTimeAsync(2_000) // #8 耗尽 → pending{X, ownerC}
    expect(getMessages).toHaveBeenCalledTimes(8)

    // D：requirement 经 A→B→C 完整传递，第四棒仍继承 X。
    list.syncAfterBarrier('question', undefined, 'q-d')
    await vi.advanceTimersByTimeAsync(0) // #9 D 首读 miss
    await vi.advanceTimersByTimeAsync(500) // #10 D 梯第二档
    expect(getMessages).toHaveBeenCalledTimes(10)
  })
})

describe('useMessages Q3（question-sync：可见会话 continuity resync 即时恢复）', () => {
  // 优先级回归锁定：resync 高于 question barrier 的维度已由 Q1 describe 中
  // 「pendingResync 在途/挂起 → barrier 挂起；resync 失败 → barrier 仍经 consumePending 补发」锁定
  //（Q3 时序适配后语义不变：barrier 等 resync 结算，resync 永不等 barrier）。

  it('resync 帧 → 零延迟启动恢复（不等 5s 节流窗），且无双发', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '初始')])) // #1 init
      .mockResolvedValueOnce(fullPage([textMsg('m1', '新'), textMsg('m2', '二')], 't2')) // #2 即时恢复
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')])) // #3+ 若误双发
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    list.onResync() // Q3：零延迟（microtask 合并）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // 不等 5s
    expect(ids(list)).toEqual(['m1', 'm2']) // 权威恢复内容落地
    expect(list.recovering.value).toBe(false)

    await vi.advanceTimersByTimeAsync(5_000) // 旧 trailing 窗全过 → 无双发
    expect(getMessages).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('inAuxBackoff 窗口内 resync → 降级 scheduleRefresh（resync）trailing，退避到期才恢复', async () => {
    function aux503(retryAfter: number): ApiError {
      return new ApiError({
        code: 'auxiliary_unavailable',
        message: 'auxiliary projection unavailable',
        httpStatus: 503,
        retryAfterSeconds: retryAfter,
      })
    }
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '初始')])) // #1 init
      .mockRejectedValueOnce(aux503(120)) // #2 refresh 失败 → 退避至 t=120s
      .mockResolvedValueOnce(fullPage([textMsg('m1', '恢复')], 't3')) // #3 退避到期后的 resync 恢复
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.refresh() // 显式刷新失败 → noteAuxBackoff（C3 落点）
    expect(getMessages).toHaveBeenCalledTimes(2)

    list.onResync() // 退避窗内 → 降级 trailing（timer = max(5s, 120s)）
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(5_000) // 节流窗到 → 仍在退避窗内：零请求
    expect(getMessages).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(115_000) // t=120s：退避到期 → resync 恢复恰一次
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(firstText(list, 'm1')).toBe('恢复')
    expect(list.recovering.value).toBe(false)
  })

  it('同批多 resync → queueMicrotask 级合并为一次恢复', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '初始')])) // #1 init
      .mockResolvedValueOnce(fullPage([textMsg('m1', '新')], 't2')) // #2 合并后的单次恢复
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')])) // #3+ 若未合并
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    list.onResync()
    list.onResync() // 同批三帧 → 一合一
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // 恰一次恢复
    await vi.advanceTimersByTimeAsync(15_000) // 无尾随补发
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('resync 优先级高于 digest：digest 先挂 5s trailing refresh → 同批 resync 吸收定时器，仅恢复无多余 refresh', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '初始')])) // #1 init（pageOf 无 since token → digest 走 scheduleRefresh(refresh)）
      .mockResolvedValueOnce(fullPage([textMsg('m1', 'resync 恢复')], 't2')) // #2 即时恢复
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')])) // #3+ 若 digest 补偿误发
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest(digestOf('sess-1')) // digest 先到 → scheduleRefresh('refresh') 5s trailing
    list.onResync() // 同批 resync → pendingAction 升级 resync + microtask 吸收（cancelDigestTimer）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // 仅一次恢复（含 digest 数据面）
    expect(firstText(list, 'm1')).toBe('resync 恢复')

    await vi.advanceTimersByTimeAsync(5_000) // digest 的 5s 窗到点 → 定时器已被吸收：无多余 refresh
    expect(getMessages).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
  })
})

describe('useMessages rev-1 门控修复（Q3：resync 接管在途初始请求 + 恢复在途 digest 补偿）', () => {
  it('BLOCK1-a：初始请求在途 → resync 即时接管（unloaded 恢复路径）——首读与 loadInitial 同规（limit 100），晚到旧初始响应代次丢弃不为最终结果', async () => {
    let releaseInit!: (v: MessagesPage) => void
    let releaseRecovery!: (v: MessagesPage) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementationOnce(() => new Promise<MessagesPage>((resolve) => (releaseInit = resolve))) // #1 初始（在途 held）
      .mockImplementationOnce(() => new Promise<MessagesPage>((resolve) => (releaseRecovery = resolve))) // #2 unloaded 恢复（held）
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')])) // #3+
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.loading.value).toBe(true) // #1 初始在途

    list.onResync() // resync 帧 → microtask → 统一入口 resyncRecovery（unloaded 分支，bumpSeq 作废 #1）
    await vi.advanceTimersByTimeAsync(0)
    expect(list.recovering.value).toBe(true) // 恢复接管在途
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(vi.mocked(getMessages).mock.calls[1]?.[1]).toEqual({
      limit: 100,
      directory: '/work',
    }) // 首读与 loadInitial 同规（INITIAL_LIMIT）

    releaseInit(fullPage([textMsg('m0', '断流前旧快照')], 't-stale')) // 旧初始响应晚到 → 代次失配丢弃
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual([]) // 旧快照不落地
    expect(list.loading.value).toBe(true) // 闸门仍由恢复持有（stale finally 不误清）

    releaseRecovery(fullPage([textMsg('m1', '权威恢复')], 't2')) // 恢复返回权威页 → 最终结果
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1'])
    expect(firstText(list, 'm1')).toBe('权威恢复')
    expect(list.loading.value).toBe(false)
    expect(list.refreshing.value).toBe(false)
    expect(list.recovering.value).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(2) // 无多余请求
  })

  it('BLOCK1-b（在途变体）：初始在途 → resync → barrier 挂起（pendingAction 同步可见）→ 恢复成功结算补发 barrier，权威页含 hint 落地', async () => {
    let releaseInit!: (v: MessagesPage) => void
    let releaseRecovery!: (v: MessagesPage) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementationOnce(() => new Promise<MessagesPage>((resolve) => (releaseInit = resolve))) // #1 初始在途
      .mockImplementationOnce(() => new Promise<MessagesPage>((resolve) => (releaseRecovery = resolve))) // #2 恢复在途
      .mockResolvedValueOnce(fullPage([textMsg('m1', '权威恢复'), textMsg('live-1', '问题后的权威行')], 't4')) // #3 barrier 补发读（含 hint）
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync() // 同步置 pendingAction='resync'（对 barrier 入口可见）
    list.syncAfterBarrier('question', 'live-1', 'q1') // 恢复挂起 → barrier 进 pendingBarrier
    await vi.advanceTimersByTimeAsync(0)
    expect(list.recovering.value).toBe(true)
    expect(getMessages).toHaveBeenCalledTimes(2) // barrier 未抢跑（挂起）

    releaseInit(pageOf([textMsg('m0', '旧快照')])) // 晚到初始 → 代次丢弃
    releaseRecovery(fullPage([textMsg('m1', '权威恢复'), textMsg('live-1', '问题后的权威行')], 't3')) // 恢复成功
    await vi.advanceTimersByTimeAsync(0)
    // 恢复结算 consumePending('resync')（成功同规）→ pendingBarrier 补发 #3，hint 在场 → 不爬梯
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(ids(list)).toEqual(['m1', 'live-1'])
    expect(list.recovering.value).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(3) // 无重复
  })

  it('BLOCK1-b（失败变体）：初始失败 → resync → barrier 挂起 → 恢复失败（recoveryError 保留）→ barrier 仍补发落地（旧路径：loadInitial 失败不消费 → 永久饥饿）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('初始失败')) // #1 初始失败（loaded=false）
      .mockRejectedValueOnce(new Error('恢复失败')) // #2 恢复失败
      .mockResolvedValueOnce(fullPage([textMsg('m1', '初始'), textMsg('live-1', '问题后的权威行')], 't1')) // #3 barrier 补发
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.error.value).not.toBeNull() // 初始失败留痕

    list.onResync() // microtask → unloaded 恢复
    list.syncAfterBarrier('question', 'live-1', 'q1') // pendingBarrier 挂起
    await vi.advanceTimersByTimeAsync(0)
    // 恢复失败 → recoveryError；结算 consumePending('resync')（失败同规）→ barrier 补发 #3
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(list.recoveryError.value).not.toBeNull() // 恢复失败事实保留（F2：可 retryRecovery）
    expect(ids(list)).toEqual(['m1', 'live-1']) // barrier 落地 ✓
    expect(list.error.value).toBeNull() // barrier 成功清 error 通道
    expect(list.recovering.value).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(3)
  })

  it('BLOCK2-a（方案 A）：恢复 R 在途 → digest 不直启 delta（降级留痕）→ R 晚归旧页 → 结算补偿 refresh 落 D，token 不回退', async () => {
    let releaseR!: (v: MessagesPage) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init → SYNCED(token t1)
      .mockImplementationOnce(() => new Promise<MessagesPage>((resolve) => (releaseR = resolve))) // #2 R（恢复，held）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一'), textMsg('m2', 'D 的新文本')], 't2')) // #3 补偿 refresh（含 D）
      .mockResolvedValueOnce(deltaPage([], [], 't3')) // #4 token 探针 delta
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync() // → R 零延迟启动（#2 held）
    await vi.advanceTimersByTimeAsync(0)
    expect(list.recovering.value).toBe(true)

    list.onDigest(digestOf('sess-1')) // digest D：R 在途 → 不得直启 delta（旧 bug：delta 落地推 token、R 晚归回退 → D 永久丢）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // 无 delta 请求 ✓
    expect(vi.mocked(getMessages).mock.calls[1]?.[1]).not.toHaveProperty('since') // #2 是全量恢复读

    releaseR(fullPage([textMsg('m1', 'R 的旧页')], 't0')) // R 晚归旧页（token 过渡态回退至 t0）
    await vi.advanceTimersByTimeAsync(0)
    expect(firstText(list, 'm1')).toBe('R 的旧页')
    expect(list.recovering.value).toBe(false)

    await vi.advanceTimersByTimeAsync(5_000) // R 结算：D 因果（pendingRefreshGen>=R seq）→ 补偿 refresh #3
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(firstText(list, 'm2')).toBe('D 的新文本') // D 不丢 ✓

    list.onDigest(digestOf('sess-1')) // token 探针：SYNCED → delta 直启且 since=t2（证明 token 未被 R 回退到 t0）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(vi.mocked(getMessages).mock.calls[3]?.[1]).toMatchObject({ since: 't2' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(4) // 无多余补偿
  })

  it('BLOCK2-b：R 先完成结算 → 后续 digest 在 SYNCED 正常直启 delta（补偿路径不误伤正常差分）', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init
      .mockResolvedValueOnce(fullPage([textMsg('m1', '权威恢复')], 't2')) // #2 R（即时完成）
      .mockResolvedValueOnce(deltaPage([textMsg('m2', 'D 的增量')], [], 't3')) // #3 digest → delta
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(firstText(list, 'm1')).toBe('权威恢复')

    list.onDigest(digestOf('sess-1')) // 无在途权威 → SYNCED 直启 delta（since=t2）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(vi.mocked(getMessages).mock.calls[2]?.[1]).toMatchObject({ since: 't2' })
    expect(ids(list)).toEqual(['m1', 'm2']) // 增量尾插落地
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(3) // 无多余
  })

  it('BLOCK2-c：同批 digest→resync（正常 SYNCED，fullPage token）——digest 先启 delta、resync microtask 零延迟接管作废之，恰一次恢复、最终 token=恢复页', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init → SYNCED
      .mockResolvedValueOnce(deltaPage([textMsg('m2', '增量')], [], 't2')) // #2 digest 的 delta（同批先启，微任务序先落地）
      .mockResolvedValueOnce(fullPage([textMsg('m1', '权威恢复')], 't3')) // #3 resync 恢复（接管）
      .mockResolvedValueOnce(deltaPage([], [], 't4')) // #4 token 探针
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest(digestOf('sess-1')) // SYNCED → delta #2 直启（await 续体排队）
    list.onResync() // 同批 resync → microtask（排队在后）→ bumpSeq 作废 delta 后续、接管恢复
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // init + delta + 恢复（恰一次恢复）
    expect(firstText(list, 'm1')).toBe('权威恢复')

    list.onDigest(digestOf('sess-1')) // token 探针：since=t3（恢复页 token，非 t1/t2）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(vi.mocked(getMessages).mock.calls[3]?.[1]).toMatchObject({ since: 't3' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(4) // 吸收干净：无 trailing 恢复/补偿
  })

  it('A4（rev-1 复审 Q3）：resync 到达 → delta 先启动（held）→ resyncRecovery bumpSeq → 释放 delta → 整包丢弃（列表/token 不受影响），恢复页照常落地', async () => {
    let releaseDelta!: (v: MessagesPage) => void
    let releaseRecovery!: (v: MessagesPage) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '一')], 't1')) // #1 init → SYNCED(token t1)
      .mockImplementationOnce(
        () => new Promise<MessagesPage>((resolve) => (releaseDelta = resolve)),
      ) // #2 delta（held——digest 先启，响应晚归）
      .mockImplementationOnce(
        () => new Promise<MessagesPage>((resolve) => (releaseRecovery = resolve)),
      ) // #3 resyncRecovery 恢复页（held——保持恢复在途以观察 delta 晚归）
      .mockResolvedValueOnce(deltaPage([], [], 't6')) // #4 token 探针
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onDigest(digestOf('sess-1')) // SYNCED → delta #2 直启（held 在途）
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getMessages).mock.calls[1]?.[1]).toMatchObject({ since: 't1' })
    expect(list.recovering.value).toBe(false) // delta 在途，尚未恢复

    list.onResync() // resync 到达 → microtask → resyncRecovery（bumpSeq 作废在途 delta）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // 恢复请求 #3 已发出（held）
    expect(list.recovering.value).toBe(true)

    // 释放 held delta（晚归）：携带 m2 增量 + token t2——必须整包丢弃。
    releaseDelta(deltaPage([textMsg('m2', 'delta 增量（必须丢弃）')], [], 't2'))
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1']) // 列表不受 delta 影响（m2 未落地）
    expect(list.recovering.value).toBe(true) // 恢复仍持有所有权

    releaseRecovery(fullPage([textMsg('m1', '权威恢复'), textMsg('m3', '恢复新增')], 't5')) // 恢复页落地
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'm3']) // 恢复页整体替换照常
    expect(firstText(list, 'm1')).toBe('权威恢复')
    expect(list.recovering.value).toBe(false)

    list.onDigest(digestOf('sess-1')) // token 探针：since=t5（恢复页 token——
    // delta 的 t2 未推进、亦未被采纳）
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(vi.mocked(getMessages).mock.calls[3]?.[1]).toMatchObject({ since: 't5' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(4) // 无多余
  })

  it('建议②（第十轮 F1 回归）：aux 退避挂起 resync + retryRecovery() 强制启动 + digest——旧 resync 吸收、digest 因果保留，A 成功清退避后节流窗补偿恰一次', async () => {
    function aux503(retryAfter: number): ApiError {
      return new ApiError({
        code: 'auxiliary_unavailable',
        message: 'auxiliary projection unavailable',
        httpStatus: 503,
        retryAfterSeconds: retryAfter,
      })
    }
    let releaseA!: (v: MessagesPage) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')])) // #1 init
      .mockRejectedValueOnce(aux503(120)) // #2 refresh 失败 → aux 退避 120s
      .mockImplementationOnce(() => new Promise<MessagesPage>((resolve) => (releaseA = resolve))) // #3 retryRecovery 恢复 A（held）
      .mockResolvedValueOnce(pageOf([textMsg('m1', 'D 的新文本')])) // #4 digest 补偿 refresh（含 D）
      .mockResolvedValue(pageOf([textMsg('m9', '不应再有调用')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    await list.refresh() // #2 → 503 → 退避至 t=120s
    expect(list.error.value).not.toBeNull()

    list.onResync() // 退避窗内 → 降级 scheduleRefresh('resync')（pendingResyncGen=gen2 挂起）
    const done = list.retryRecovery() // 用户强制重试 → 恢复 A（bumpSeq=gen3）接管
    list.onDigest(digestOf('sess-1')) // digest D：A 在途（recovering）→ 留痕 pendingRefreshGen=gen3（BLOCK2 降级路径）
    await vi.advanceTimersByTimeAsync(0)
    expect(list.recovering.value).toBe(true)

    releaseA(pageOf([textMsg('m1', 'A 的旧快照')])) // A 晚归旧快照落地
    await done
    await vi.advanceTimersByTimeAsync(0)
    expect(firstText(list, 'm1')).toBe('A 的旧快照')
    expect(list.recovering.value).toBe(false)

    // A 成功 → adoptTokenFromFullPage → clearAuxBackoff（服务端已证健康，退避
    // 提前解除）→ digest 补偿按节流窗（5s）落地，无需等 120s。
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(4) // #4 = digest 补偿 refresh（旧 resync gen2<gen3 被吸收：恰一次，无 trailing 恢复叠加）
    expect(firstText(list, 'm1')).toBe('D 的新文本') // D 落地 ✓
    expect(list.recovering.value).toBe(false)
    expect(list.refreshing.value).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(4) // 无双发
    expect(firstText(list, 'm1')).toBe('D 的新文本')
  })
})

/* =========================================================================
 * OBS-1（Task 1 characterization）：liveClosure coalescer 公共契约——
 * 提取前在旧实现上冻结的三项边界行为，提取后必须原样通过（不改断言）。
 * ======================================================================= */
describe('useMessages liveClosure coalescer 公共契约', () => {
  it('同 key 在途只保留最新 trailing：旧 trailing 结算 null，首读后仅补发一次', async () => {
    const first = deferred<MessageSkeleton>()
    const trailing = deferred<MessageSkeleton>()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => trailing.promise)
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    const owner = list.fetchFullForLiveClosure('lm1')
    const superseded = list.fetchFullForLiveClosure('lm1')
    const latest = list.fetchFullForLiveClosure('lm1')

    await expect(superseded).resolves.toBeNull()
    expect(getMessageFull).toHaveBeenCalledTimes(1)

    first.resolve(textMsg('lm1', '第一读'))
    await expect(owner).resolves.toEqual(textMsg('lm1', '第一读'))
    expect(getMessageFull).toHaveBeenCalledTimes(2)

    trailing.resolve(textMsg('lm1', '尾随读'))
    await expect(latest).resolves.toEqual(textMsg('lm1', '尾随读'))
    expect(getMessageFull).toHaveBeenCalledTimes(2)
  })

  it('跨 MID 即时取代；旧 owner 晚归不清新 owner，同 M2 后续触发仍为 trailing', async () => {
    const m1 = deferred<MessageSkeleton>()
    const m2 = deferred<MessageSkeleton>()
    const m2Trailing = deferred<MessageSkeleton>()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => m1.promise)
      .mockImplementationOnce(() => m2.promise)
      .mockImplementationOnce(() => m2Trailing.promise)
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    const oldOwner = list.fetchFullForLiveClosure('lm1')
    const newOwner = list.fetchFullForLiveClosure('lm2')
    expect(getMessageFull).toHaveBeenCalledTimes(2)

    m1.resolve(textMsg('lm1', 'M1 迟到终稿'))
    await expect(oldOwner).resolves.toEqual(textMsg('lm1', 'M1 迟到终稿'))

    const queuedForM2 = list.fetchFullForLiveClosure('lm2')
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    m2.resolve(textMsg('lm2', 'M2 首读'))
    await expect(newOwner).resolves.toEqual(textMsg('lm2', 'M2 首读'))
    expect(getMessageFull).toHaveBeenCalledTimes(3)

    m2Trailing.resolve(textMsg('lm2', 'M2 尾随'))
    await expect(queuedForM2).resolves.toEqual(textMsg('lm2', 'M2 尾随'))
  })

  it('session reset 作废旧 owner 与 trailing，新 session 可立即发新读', async () => {
    const old = deferred<MessageSkeleton>()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValueOnce(textMsg('lm2', '新会话终稿'))
    const { sidRef, list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    const owner = list.fetchFullForLiveClosure('lm1')
    const trailing = list.fetchFullForLiveClosure('lm1')
    sidRef.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)

    await expect(trailing).resolves.toBeNull()
    old.resolve(textMsg('lm1', '旧会话迟到'))
    await expect(owner).resolves.toBeNull()

    await expect(list.fetchFullForLiveClosure('lm2')).resolves.toEqual(textMsg('lm2', '新会话终稿'))
    expect(getMessageFull).toHaveBeenLastCalledWith('sess-2', 'lm2', '/work')
  })
})

/* =========================================================================
 * CQ-003：adoptLiveClosureFull（handover 前把 closure /full 终稿原位替换进列表）
 * 极窄 API：仅替换已存在且 ID 匹配的列表项；不动 cursor/token/pagination。
 * ======================================================================= */
describe('useMessages CQ-003（adoptLiveClosureFull：closure /full 终稿原位替换）', () => {
  it('匹配 MID → 原位替换为 /full 终稿（含 time.end part），列表其余项与顺序不变', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧一'), placeholderMsg('lm1'), textMsg('m3', '旧三')], 'cur-9'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m1', 'lm1', 'm3'])

    const closureFull: MessageSkeleton = {
      info: { id: 'lm1', role: 'assistant', time: { updated: '2026-08-16T00:01:00Z' } },
      parts: [{ id: 'p0', type: 'text', text: 'REST 终稿全文', time: { start: '2026-08-16T00:00:50Z', end: '2026-08-16T00:01:00Z' } }],
    }
    expect(list.adoptLiveClosureFull('lm1', closureFull)).toBe(true)
    // 原位替换（slice 重建数组——reactive 安全），ID 顺序不变，薄 skeleton 被终稿取代
    expect(ids(list)).toEqual(['m1', 'lm1', 'm3'])
    expect(firstText(list, 'lm1')).toBe('REST 终稿全文')
    expect(firstText(list, 'm1')).toBe('旧一')
    expect(firstText(list, 'm3')).toBe('旧三')
    // 零网络副作用
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(getMessageFull).not.toHaveBeenCalled()
  })

  it('缺席 MID / full 自身 ID 失配 → 不变且返回 false；不插入无证据项', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValueOnce(pageOf([textMsg('m1', '你好')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    // 列表不含 lm2 → 不插入
    const stranger: MessageSkeleton = {
      info: { id: 'lm2', role: 'assistant' },
      parts: [{ id: 'p0', type: 'text', text: '无证据终稿' }],
    }
    expect(list.adoptLiveClosureFull('lm2', stranger)).toBe(false)
    expect(ids(list)).toEqual(['m1'])

    // 列表含 lm1，但 full 自身 ID 是别的消息 → 拒绝替换
    const mismatched: MessageSkeleton = {
      info: { id: 'other', role: 'assistant' },
      parts: [{ id: 'p0', type: 'text', text: '错位终稿' }],
    }
    expect(list.adoptLiveClosureFull('m1', mismatched)).toBe(false)
    expect(firstText(list, 'm1')).toBe('你好')
    expect(ids(list)).toEqual(['m1'])
  })

  it('不动 cursor / 同步 token / 分页加载——替换后 loadMore/refresh 照常语义', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('lm1')], 'cur-9'))
      .mockResolvedValueOnce(pageOf([textMsg('m0', '更早')], null))
      .mockResolvedValueOnce(fullPage([textMsg('lm1', '刷新后权威')], 'since-1'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.hasMore.value).toBe(true)

    const closureFull: MessageSkeleton = {
      info: { id: 'lm1', role: 'assistant' },
      parts: [{ id: 'p0', type: 'text', text: 'closure 终稿', time: { start: '2026-08-16T00:00:50Z', end: '2026-08-16T00:01:00Z' } }],
    }
    expect(list.adoptLiveClosureFull('lm1', closureFull)).toBe(true)
    expect(firstText(list, 'lm1')).toBe('closure 终稿')
    expect(list.hasMore.value).toBe(true) // cursor/hasMore 未被触碰

    // 翻页照常走既有 cursor（未被替换破坏）
    await list.loadMore()
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { before: 'cur-9', limit: 50, directory: '/work' })
    expect(ids(list)).toEqual(['m0', 'lm1'])

    // refresh 照常发布权威页（closure 替换是瞬时快照，不改变后续权威语义）
    await list.refresh()
    expect(firstText(list, 'lm1')).toBe('刷新后权威')
  })
})
