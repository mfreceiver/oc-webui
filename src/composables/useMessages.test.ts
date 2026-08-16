/**
 * useMessages 数据流测试：mock @/api/endpoints + fake timers。
 * 覆盖：冷启动首页（limit=50）、hasMore/loadMore 前插/游标尽/重叠去重、
 * 防重入（loadInitial/loadMore/expand 在途）、placeholder 展开（full 替换、
 * expanded 防重、独立错误+重试，R4）、digest 节流首页刷新（本会话/他会话/
 * 合并/在途补偿/失败驱动重试）、onResync 节流恢复（共用窗口、与 digest
 * 合并、失败升级 loadInitial、已展开与深层页保留）、已展开消息不回退 +
 * 深层页保留、初始错误/重试、会话切换重置。
 */
import { effectScope, ref, type EffectScope, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getMessageFull, getMessages } from '../api/endpoints'
import type { MessageSkeleton, Page } from '../api/protocol'
import { useMessages, type UseMessagesReturn } from './useMessages'

vi.mock('../api/endpoints', () => ({
  getMessages: vi.fn(),
  getMessageFull: vi.fn(),
}))

const T0 = '2026-08-16T00:00:00Z'

/** 文本消息骨架（单个 text part）。 */
function textMsg(id: string, text: string, role = 'user'): MessageSkeleton {
  return {
    info: { id, role, time: { created: T0, updated: T0 } },
    parts: [{ id: `${id}-p0`, type: 'text', text }],
  }
}

/** 无 renderable 内容的消息骨架：sidecar 追加 thin_placeholder_* part（skeleton.py:448-452）。 */
function placeholderMsg(id: string, role = 'assistant'): MessageSkeleton {
  return {
    info: { id, role, time: { created: T0, updated: T0 } },
    parts: [
      {
        id: `thin_placeholder_${id}`,
        messageID: id,
        type: 'text',
        text: '…',
        hasFull: true,
        omitted: ['parts'],
      },
    ],
  }
}

function pageOf(items: MessageSkeleton[], nextCursor: string | null = null): Page<MessageSkeleton> {
  return { items, nextCursor, complete: nextCursor === null }
}

let scope: EffectScope | null = null

function setup(sid?: string | Ref<string>, directory?: string): { list: UseMessagesReturn; sidRef: Ref<string> } {
  scope = effectScope()
  const sidRef = typeof sid === 'string' || sid === undefined ? ref(sid ?? 'sess-1') : sid
  const dirRef = ref<string | null | undefined>(directory)
  const list = scope.run(() => useMessages(sidRef, { directory: dirRef }))!
  return { list, sidRef }
}

function ids(list: UseMessagesReturn): Array<string | undefined> {
  return list.messages.value.map((m) => m.info?.id)
}

function firstText(m: MessageSkeleton): string {
  return String(m.parts[0]?.text)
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

describe('useMessages', () => {
  it('loads the latest page (limit=50) on creation', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(getMessages).toHaveBeenCalledWith('sess-1', { limit: 50, directory: undefined })
    expect(ids(list)).toEqual(['m1'])
    expect(list.loading.value).toBe(false)
    expect(list.hasMore.value).toBe(false) // nextCursor === null → 游标尽
    expect(list.error.value).toBeNull()
  })

  it('threads the opts.directory ref into page fetches and expansion (explicit arg wins)', async () => {
    const { list } = setup('sess-1', '/work')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledWith('sess-1', { limit: 50, directory: '/work' })
    await list.expandMessage('m1')
    expect(getMessageFull).toHaveBeenCalledWith('sess-1', 'm1', '/work')
    await list.expandMessage('m9', '/explicit')
    expect(getMessageFull).toHaveBeenLastCalledWith('sess-1', 'm9', '/explicit')
  })

  it('loadMore pages older messages via the before cursor, prepends them, and stops at exhaustion', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m3', '三'), textMsg('m4', '四')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一'), textMsg('m2', '二')], null))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.hasMore.value).toBe(true)
    await list.loadMore()
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', {
      before: 'cur-1',
      limit: 50,
      directory: undefined,
    })
    expect(ids(list)).toEqual(['m1', 'm2', 'm3', 'm4']) // 更旧前插，升序保持
    expect(list.hasMore.value).toBe(false)
    const calls = vi.mocked(getMessages).mock.calls.length
    await list.loadMore() // 游标尽 → 不再请求
    expect(vi.mocked(getMessages).mock.calls.length).toBe(calls)
  })

  it('loadMore drops ids already in the list (page overlap)', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二'), textMsg('m3', '三')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一'), textMsg('m2', '旧页重复')], null))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore()
    expect(ids(list)).toEqual(['m1', 'm2', 'm3'])
    expect(firstText(list.messages.value[1]!)).toBe('二') // 列表内版本保留
  })

  it('loadInitial is re-entrant guarded while in flight', async () => {
    let resolveFirst!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((r) => { resolveFirst = r }))
      .mockResolvedValue(pageOf([textMsg('m1', '一')]))
    const { list } = setup()
    await list.loadInitial() // 冷启动在途 → 直接返回
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)
    resolveFirst(pageOf([textMsg('m1', '一')]))
    await vi.advanceTimersByTimeAsync(0)
    await list.loadInitial() // 完成后重新可入
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('loadMore is re-entrant guarded while in flight', async () => {
    let resolveOlder!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二')], 'cur-1'))
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((r) => { resolveOlder = r }))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    void list.loadMore()
    void list.loadMore() // 在途 → 直接返回
    resolveOlder(pageOf([textMsg('m1', '一')], null))
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // 仅一次翻页请求
    expect(ids(list)).toEqual(['m1', 'm2'])
  })

  it('expandMessage replaces the skeleton with the full message and records expanded (idempotent)', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([placeholderMsg('m2')]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m2', '这是全文内容'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.expandMessage('m2')
    expect(getMessageFull).toHaveBeenCalledWith('sess-1', 'm2', undefined)
    expect(list.expanded.value.has('m2')).toBe(true)
    expect(firstText(list.messages.value[0]!)).toBe('这是全文内容') // full 整体替换
    await list.expandMessage('m2') // 已展开 → 防重
    expect(getMessageFull).toHaveBeenCalledTimes(1)
  })

  it('expandMessage is re-entrant guarded while the full fetch is in flight', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([placeholderMsg('m2')]))
    let resolveFull!: (m: MessageSkeleton) => void
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((r) => { resolveFull = r }))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    void list.expandMessage('m2')
    void list.expandMessage('m2') // 在途 → 直接返回
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    resolveFull(textMsg('m2', '全文'))
    await vi.advanceTimersByTimeAsync(0)
    expect(list.expanded.value.has('m2')).toBe(true)
  })

  it('expansion failure yields an independent per-message error + retry succeeds (R4)', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([placeholderMsg('m2')]))
    vi.mocked(getMessageFull)
      .mockReset()
      .mockRejectedValueOnce(new Error('展开失败 503'))
      .mockResolvedValueOnce(textMsg('m2', '重试后的全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.expandMessage('m2')
    expect(list.expandErrors.value['m2']).toBe('展开失败 503')
    expect(list.error.value).toBeNull() // 不污染列表级错误
    expect(list.messages.value[0]!.parts[0]!.id).toBe('thin_placeholder_m2') // skeleton 原样保留
    expect(list.expanded.value.has('m2')).toBe(false)
    await list.expandMessage('m2') // 重试成功
    expect(list.expandErrors.value['m2']).toBeUndefined()
    expect(list.expanded.value.has('m2')).toBe(true)
    expect(firstText(list.messages.value[0]!)).toBe('重试后的全文')
  })

  it('digest for the current session throttles (trailing ≤1/5s) a first-page refetch without before', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(100) // digest 到达于 t=100ms
    list.onDigest({ sessionID: 'sess-1', updatedAt: 100 })
    await vi.advanceTimersByTimeAsync(4_899)
    expect(getMessages).toHaveBeenCalledTimes(1) // 窗口内未重拉
    await vi.advanceTimersByTimeAsync(1) // t=5000：距上次首页拉取整 5s
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: undefined })
    expect(list.messages.value).toEqual([textMsg('m1', '你好')])
  })

  it('multiple digests within the window coalesce into a single refetch', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 'sess-1', updatedAt: 1 })
    list.onDigest({ sessionID: 'sess-1', updatedAt: 2, messageID: 'mx' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2) // 初始 1 + 合并后 1
  })

  it('digest for another session is ignored', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 'sess-other', updatedAt: 1 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(1)
  })

  it('digest refresh replaces only the first page: older pages kept, expanded message never regresses', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2'), textMsg('m3', '三')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null))
      .mockResolvedValueOnce(
        pageOf([placeholderMsg('m2'), textMsg('m3', '三 NEW'), textMsg('m4', '四')], 'cur-2'),
      )
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m2', 'm2 的全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore() // 深层页 → [m1, m2, m3]，游标尽
    await list.expandMessage('m2') // m2 → full
    list.onDigest({ sessionID: 'sess-1', updatedAt: 1 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ids(list)).toEqual(['m1', 'm2', 'm3', 'm4']) // 旧页保留 + 新消息进入
    expect(firstText(list.messages.value[1]!)).toBe('m2 的全文') // 已展开不回退为 skeleton
    expect(firstText(list.messages.value[2]!)).toBe('三 NEW') // 首页数据已刷新
    // 已深翻页：深层游标不因首页刷新回退（refresh 的 cur-2 不采用）
    expect(list.hasMore.value).toBe(false)
  })

  it('a failed digest refresh keeps the list and surfaces the error; retry clears it', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockRejectedValueOnce(new Error('刷新失败'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一 NEW')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 'sess-1', updatedAt: 1 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(list.error.value).toBe('刷新失败')
    expect(ids(list)).toEqual(['m1']) // 列表保持旧数据
    await list.refresh() // 横幅重试
    expect(list.error.value).toBeNull()
    expect(firstText(list.messages.value[0]!)).toBe('一 NEW')
  })

  it('digest arriving while the initial load is in flight is compensated after it completes', async () => {
    let resolveInitial!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((r) => { resolveInitial = r }))
      .mockResolvedValue(pageOf([textMsg('m1', '一')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(100)
    list.onDigest({ sessionID: 'sess-1', updatedAt: 100 }) // 初始加载在途
    await vi.advanceTimersByTimeAsync(4_900) // t=5000：节流到点但 load 仍挂起 → 挂起补偿
    expect(getMessages).toHaveBeenCalledTimes(1)
    resolveInitial(pageOf([textMsg('m1', '一')]))
    await vi.advanceTimersByTimeAsync(0) // 距上次拉取已 >5s → 补偿刷新立即调度执行
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: undefined })
  })

  it('digest after a failed initial load drives a full loadInitial retry', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('sidecar 不可达'))
      .mockResolvedValue(pageOf([textMsg('m1', '一')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.error.value).toBe('sidecar 不可达')
    expect(list.messages.value).toEqual([])
    list.onDigest({ sessionID: 'sess-1', updatedAt: 1 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(list.error.value).toBeNull()
    expect(ids(list)).toEqual(['m1'])
  })

  it('initial load failure surfaces the error state; explicit retry recovers', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('sidecar 不可达'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.error.value).toBe('sidecar 不可达')
    expect(list.loading.value).toBe(false)
    expect(list.messages.value).toEqual([])
    await list.loadInitial() // 重试
    expect(list.error.value).toBeNull()
    expect(ids(list)).toEqual(['m1'])
  })

  it('onResync refreshes the first page through the shared ≤1/5s window, keeping expanded and deep pages', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2'), textMsg('m3', '三')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null)) // loadMore 深层页
      .mockResolvedValueOnce(
        pageOf([placeholderMsg('m2'), textMsg('m3', '三 NEW'), textMsg('m4', '四')], 'cur-2'),
      )
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m2', 'm2 的全文'))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.loadMore() // 深层页 → [m1, m2, m3]
    await list.expandMessage('m2') // m2 → full
    list.onResync()
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getMessages).toHaveBeenCalledTimes(2) // 共用窗口内未重拉
    await vi.advanceTimersByTimeAsync(1) // t=5000：距上次首页拉取整 5s
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: undefined })
    expect(ids(list)).toEqual(['m1', 'm2', 'm3', 'm4']) // 深层页保留 + 新消息进入
    expect(firstText(list.messages.value[1]!)).toBe('m2 的全文') // 已展开不回退
    expect(firstText(list.messages.value[2]!)).toBe('三 NEW') // 首页数据已刷新
    expect(list.hasMore.value).toBe(false) // 深层游标不因 resync 回退
  })

  it('onResync coalesces with a digest in the same window into a single refetch', async () => {
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    list.onDigest({ sessionID: 'sess-1', updatedAt: 1 })
    list.onResync() // 同窗口 → 合并
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2) // 初始 1 + 合并后 1（非 4）
  })

  it('onResync after a failed initial load upgrades to a full loadInitial retry', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('sidecar 不可达'))
      .mockResolvedValue(pageOf([textMsg('m1', '一')]))
    const { list } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(list.error.value).toBe('sidecar 不可达')
    list.onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(list.error.value).toBeNull()
    expect(ids(list)).toEqual(['m1'])
  })

  it('switching sessions resets state (expanded cleared) and reloads', async () => {
    const { list, sidRef } = setup()
    await vi.advanceTimersByTimeAsync(0)
    await list.expandMessage('m1')
    expect(list.expanded.value.size).toBe(1)
    vi.mocked(getMessages).mockResolvedValueOnce(pageOf([textMsg('x1', '新会话消息')]))
    sidRef.value = 'sess-2'
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenLastCalledWith('sess-2', { limit: 50, directory: undefined })
    expect(ids(list)).toEqual(['x1'])
    expect(list.expanded.value.size).toBe(0)
    expect(list.error.value).toBeNull()
  })
})
