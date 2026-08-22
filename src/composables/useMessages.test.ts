/**
 * useMessages 单测（rev-sgpt 终审后语义）：
 *  - 骨架/分页：limit=50、before 游标前插、去重、游标尽；
 *  - 展开：full 替换、expanded 防重、在途防重、失败独立错误 + 重试（R4）、
 *    F2 fail-closed（无 directory 拒绝请求）；
 *  - digest：节流合并、他会话忽略、只刷新首页（已展开不回退——追加语义）；
 *  - resync（F1 权威冷启动恢复，契约 v2-contract.md:295-301,411-420）：
 *    锚点 drain 覆盖深页、已删消息消失、已展开 full 重验证取新内容、
 *    页数上限封顶不悬挂、与 digest 共窗合并、初始失败升级 loadInitial。
 * fake timers：节流窗口 5s；每测 afterEach 恢复真实定时器 + unstub。
 */
import { effectScope, ref, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getMessageFull, getMessages } from '../api/endpoints'
import type { DigestPayload, MessageSkeleton, Page } from '../api/protocol'
import { useMessages, type UseMessagesOptions, type UseMessagesReturn } from './useMessages'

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

function digestOf(sessionID: string): DigestPayload {
  return { sessionID }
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
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getMessages).toHaveBeenCalledTimes(2) // 共用窗口内合并
    await vi.advanceTimersByTimeAsync(1) // 冷启动 + drain + 重验证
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
    await vi.advanceTimersByTimeAsync(60_000) // 再等一分钟：T5 兜底对账触发第 7 次（安全静默）
    expect(getMessages).toHaveBeenCalledTimes(7) // 6 drain + 1 T5 catchUpPoll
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
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getMessages).toHaveBeenCalledTimes(1) // 节流窗口内合并
    await vi.advanceTimersByTimeAsync(1)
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

  it('第九轮 F1 场景①：恢复 A 在途（慢）→ 帧到达（gen 相等边界：帧快照 = A 启动代次）→ A 成功结算 → 必须启动 trailing B', async () => {
    let releaseA!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseA = resolve)),
      ) // 恢复 A（慢但在途）
      .mockResolvedValue(pageOf([textMsg('m3', '三')])) // trailing 恢复 B
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // A 启动（#2）
    expect(list.recovering.value).toBe(true)

    list.onResync() // A 在途时帧到达：pendingResyncGen 快照 = A 的启动代次（gen 相等）
    releaseA(pageOf([textMsg('m2', '二')], null)) // A 成功结算：consumePending('resync', genA)
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(list)).toEqual(['m2']) // A 数据落地
    expect(list.recovering.value).toBe(false)

    await vi.advanceTimersByTimeAsync(5_000) // trailing B 窗口到期
    expect(getMessages).toHaveBeenCalledTimes(3) // B 必须执行（>= gen 不吸收）
    expect(ids(list)).toEqual(['m3']) // B 权威落地
    expect(list.recovering.value).toBe(false) // 闸门无泄漏
    expect(list.error.value).toBeNull()
    expect(list.recoveryError.value).toBeNull()

    await vi.advanceTimersByTimeAsync(10_000) // B 结算 consumePending no-op：无双触发
    expect(getMessages).toHaveBeenCalledTimes(3)
  })

  it('第九轮 F1 场景②：恢复 A 失败（reject）→ 帧到达 → 自动启动 B → B 成功清空 recoveryError（失败恢复不吞帧）', async () => {
    let rejectA!: (e: unknown) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockImplementationOnce(
        () =>
          new Promise<Page<MessageSkeleton>>((_resolve, reject) => (rejectA = reject)),
      ) // 恢复 A（将失败）
      .mockResolvedValueOnce(pageOf([textMsg('m3', '权威首页')], null)) // trailing 恢复 B
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // A 启动（#2）
    expect(list.recovering.value).toBe(true)

    list.onResync() // A 在途时帧到达（gen >= A）
    rejectA(new Error('boom')) // A 失败：recoveryError 置位 + finally 同规 consumePending
    await vi.advanceTimersByTimeAsync(0)
    expect(list.recoveryError.value).not.toBeNull() // A 失败可见
    expect(list.recovering.value).toBe(false)

    await vi.advanceTimersByTimeAsync(5_000) // trailing B 自动启动（无需人工重试）
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(ids(list)).toEqual(['m3']) // B 权威落地
    expect(list.recoveryError.value).toBeNull() // B 成功清除 A 的失败
    expect(list.recovering.value).toBe(false)
  })

  it('第九轮 F1 场景③：帧挂起（窗口未到期）→ 直调 retryRecovery 接管 → 结算 consumePending 吸收 gen< 的帧 → 不双启', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockResolvedValueOnce(pageOf([textMsg('m2', '权威首页')], null)) // 直调恢复（唯一一次恢复）
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync() // 帧：pendingAction='resync'，定时器 wait=5s（未到期）
    const done = list.retryRecovery() // 直调恢复接管：bumpSeq → 帧快照 gen < 本恢复 gen
    await done
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(ids(list)).toEqual(['m2']) // 直调恢复权威落地
    expect(list.recovering.value).toBe(false)

    await vi.advanceTimersByTimeAsync(10_000) // 帧定时器已被吸收撤销：无第二次恢复
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(ids(list)).toEqual(['m2'])
    expect(list.recovering.value).toBe(false)
  })
})

describe('useMessages digest/resync 因果分立（第十轮 F1：gen 因果只覆盖 resync，digest 不被连带丢弃）', () => {
  it('旧 resync 挂起被恢复 A 吸收时，A 请求启动后到达的 digest 必须补偿刷新落地（不连带丢弃）', async () => {
    let releaseA!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '初始')])) // #1 初始
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((): void => {})) // #2 恢复 R 永挂
      .mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseA = resolve)),
      ) // #3 恢复 A（强制重试接管 R）
      .mockResolvedValueOnce(pageOf([textMsg('m1', 'D 的新文本')], null)) // #4 补偿 refresh（含 D）
      .mockResolvedValue(pageOf([textMsg('m1', '不应再有调用')])) // #5+ 若误双发
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)

    list.onResync() // 帧 → 定时器 t=5000
    await vi.advanceTimersByTimeAsync(5_000) // R 启动（#2）永挂
    expect(list.recovering.value).toBe(true)

    list.onResync() // 旧 resync F 挂起（pendingResyncGen=2，定时器 t=10000）
    const done = list.retryRecovery() // 强制重试 → 恢复 A 接管 R（bumpSeq=3，#3 请求同步发出）
    list.onDigest(digestOf('sess-1')) // digest D 到达：A 请求启动后（gen=3 >= 3）——bug 场景：D 无痕即被连带丢弃
    releaseA(pageOf([textMsg('m1', 'A 的旧快照')], null)) // A 返回不含 D 数据的旧快照
    await done
    await vi.advanceTimersByTimeAsync(0)
    expect(firstText(list, 'm1')).toBe('A 的旧快照') // A 落地（过渡态）
    expect(list.recovering.value).toBe(false)
    expect(list.recoveryError.value).toBeNull()

    await vi.advanceTimersByTimeAsync(5_000) // F 被吸收（gen2<3 无 trailing 恢复）；D 因果保留 → 补偿 refresh（#4）
    expect(getMessages).toHaveBeenCalledTimes(4) // 初始+R+A+补偿 refresh：恰一次，无重复恢复
    expect(firstText(list, 'm1')).toBe('D 的新文本') // D 落地 ✓
    expect(list.recovering.value).toBe(false) // 闸门终态全 false
    expect(list.refreshing.value).toBe(false)
    expect(list.loading.value).toBe(false)
    expect(list.loadingMore.value).toBe(false)

    await vi.advanceTimersByTimeAsync(10_000) // 无双补偿/无双恢复
    expect(getMessages).toHaveBeenCalledTimes(4)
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

describe('useMessages T5 兜底对账 catch-up', () => {
  it('T5-C1：60s 对账恰 1 次；304 等价→视图零变更零重排；200→走 refresh 闸门', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '你好'), textMsg('m2', '再见')])) // #1 loadInitial
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(ids(list)).toEqual(['m1', 'm2'])
    expect(list.loading.value).toBe(false)

    // 60s 兜底对账：返回相同 ID 集（304 等价）→ 零变更
    vi.mocked(getMessages).mockResolvedValueOnce(pageOf([textMsg('m1', '你好'), textMsg('m2', '再见')]))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(ids(list)).toEqual(['m1', 'm2']) // 视图不变
    expect(list.refreshing.value).toBe(false) // 闸门未占用

    // 再 60s 兜底对账：返回不同 ID 集（200 等价）→ 经 refresh 闸门落地
    vi.mocked(getMessages)
      .mockResolvedValueOnce(pageOf([textMsg('m1', '新'), textMsg('m3', '新消息')]))  // #3 catchUpPoll
      .mockResolvedValueOnce(pageOf([textMsg('m1', '新'), textMsg('m3', '新消息')]))  // #4 refresh()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(ids(list)).toEqual(['m1', 'm3'])
    expect(list.refreshing.value).toBe(false)
    expect(list.loading.value).toBe(false)
    expect(list.recovering.value).toBe(false)
  })

  it('T5-C2a：会话切换→清 timer', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '会话A')])) // #1 loadInitial
    const { sidRef, list } = setup('sess-a')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    // 切会话：timer 已清除，新会话 loadInitial 重新计时
    vi.mocked(getMessages).mockReset()
    vi.mocked(getMessages).mockResolvedValueOnce(pageOf([textMsg('m2', '会话B')])) // #2 loadInitial (新会话)
    sidRef.value = 'sess-b'
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1) // 仅新会话 loadInitial
    expect(ids(list)).toEqual(['m2'])

    // 60s → 对账应针对新会话（m2）触发
    vi.mocked(getMessages).mockResolvedValueOnce(pageOf([textMsg('m2', '会话B')])) // #3 catchUpPoll (304)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('T5-C2b：组件卸载→清 timer', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '你好')])) // #1 loadInitial
    setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    // 卸载（模拟 onScopeDispose）
    scope?.stop()
    scope = null

    vi.mocked(getMessages).mockReset()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getMessages).not.toHaveBeenCalled() // timer 已清，无对账
  })

  it('T5-C2c：onResync→全量重拉一次', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '初始')])) // #1 loadInitial
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(ids(list)).toEqual(['m1'])

    vi.mocked(getMessages).mockResolvedValueOnce(pageOf([textMsg('m2', '权威重拉')])) // #2 resyncRecovery
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 节流窗口后恢复启动
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(ids(list)).toEqual(['m2'])
    expect(list.recovering.value).toBe(false)
  })
})
