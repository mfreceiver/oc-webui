/**
 * 消息主视图 composable（M1，mvp-plan §4 屏 2 + §8 M1 出口）。
 *
 * 持有：升序消息骨架列表（旧→新，新在底）、首页游标分页（loadMore 向旧翻页）、
 * placeholder 展开（full 替换 + expanded 防重 + 独立错误/重试，R4）、
 * digest 节流首页刷新（已展开消息不回退为 skeleton）。
 *
 * 分页语义（endpoints.ts MessagesQuery）：
 *  - loadInitial：getMessages {limit:50} 最新一页；
 *  - loadMore：getMessages {before: nextCursor, limit:50} 更旧一页，前插列表；
 *  - hasMore ≡ nextCursor !== null（Page.complete 同义，推导为准）。
 *
 * onDigest / onResync（由上层接线，HomeView）：
 *  - onDigest：payload.sessionID !== 当前会话 → 忽略；
 *  - onResync（server.connected / resync 帧，M1 出口「断网重连恢复」）：与
 *    digest 共用同一 ≤1/5s trailing 节流窗口（resync 风暴/重连抖动不逐帧恢复）。
 *    恢复语义 = 首页重拉 + 锚点合并，不升级为全量重载：重连丢失的帧只影响
 *    最新尾部，而会话日志 append-only——深层翻页数据与已展开 full 均不可变，
 *    全量重载会无谓丢弃深层游标与展开状态；初始加载失败时升级为整页
 *    loadInitial（列表为空，无状态可保）。
 *  - 本会话 digest / 任一 resync → trailing 节流 ≤1/5s（复用 useSessionList
 *    的节流模式）重拉首页；窗口内多次触发合并为一次；
 *  - 首页刷新只替换首页数据：更深页的旧消息按「锚点合并」保留，已展开的
 *    full 消息按 id 保留旧对象（不回退为 skeleton）；
 *  - 初始加载在途/未完成时帧到达 → pendingDigest，loadInitial 成功后
 *    补偿调度一次（在途响应可能早于服务端变更，快照偏旧）。
 *
 * 竞态防护：epoch（会话世代）——切换会话后在途旧响应全部丢弃；
 * refresh 另带自增 seq（连续 digest 刷新晚到不覆盖新结果）。
 */
import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { getMessageFull, getMessages, type MessagesQuery } from '../api/endpoints'
import type { DigestPayload, MessageSkeleton } from '../api/protocol'

const PAGE_LIMIT = 50
const DIGEST_THROTTLE_MS = 5_000

export interface UseMessagesOptions {
  /** 会话工作目录（可选 ref；expandMessage 未显式传 directory 时用它）。 */
  directory?: Ref<string | null | undefined>
}

export interface UseMessagesReturn {
  /** 升序消息列表（旧→新）。 */
  messages: Ref<MessageSkeleton[]>
  /** 首页加载中（loadInitial；防重入闸）。 */
  loading: Ref<boolean>
  /** loadMore 加载中（防重入闸）。 */
  loadingMore: Ref<boolean>
  /** 列表级错误：列表为空时是初始加载错误，非空时是刷新/翻页横幅错误。 */
  error: Ref<string | null>
  /** nextCursor !== null → 还有更旧的消息可翻。 */
  hasMore: Ref<boolean>
  /** 已成功展开为 full 的消息 id 集合（防重展开）。 */
  expanded: Ref<Set<string>>
  /** 展开请求在途的消息 id 集合（防重入 + 按钮 loading）。 */
  expanding: Ref<Set<string>>
  /** mid → 展开失败错误信息（该消息独立错误态 + 重试，R4）。 */
  expandErrors: Ref<Record<string, string>>
  /** 全量重置并重拉最新一页（初始 / 重试 / 会话切换后自动触发）。 */
  loadInitial(): Promise<void>
  /** 用 before 游标向旧翻页，前插列表。 */
  loadMore(): Promise<void>
  /** 只刷新首页数据（digest 节流动作 / 横幅重试）；不动已展开消息与深层游标。 */
  refresh(): Promise<void>
  /** 拉取 full 消息替换列表内 skeleton；directory 显式参数优先于 opts.directory。 */
  expandMessage(mid: string, directory?: string): Promise<void>
  /** SSE session.digest 帧入口（上层负责 JSON.parse frame.data）。 */
  onDigest(payload: DigestPayload): void
  /** SSE server.connected / resync 帧入口：节流恢复（首页重拉 + 锚点合并）。 */
  onResync(): void
}

/** 消息 id（info.id；缺失返回 undefined，此类消息不参与去重合并）。 */
function midOf(m: MessageSkeleton): string | undefined {
  const id = m?.info?.id
  return typeof id === 'string' && id !== '' ? id : undefined
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function useMessages(sessionId: Ref<string>, opts: UseMessagesOptions = {}): UseMessagesReturn {
  const messages = ref<MessageSkeleton[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const error = ref<string | null>(null)
  const hasMore = ref(false)
  const expanded = ref(new Set<string>())
  const expanding = ref(new Set<string>())
  const expandErrors = ref<Record<string, string>>({})

  /** 首页游标（loadMore 的 before 参数）；null = 游标尽。 */
  let nextCursor: string | null = null
  /** 已用 loadMore 翻过深层页：digest 首页刷新不回退深层游标。 */
  let pagedDeep = false
  /** 初始加载已成功（digest 分流 loadInitial / refresh）。 */
  let loaded = false
  /** 会话世代：reset 自增，在途旧响应按代丢弃。 */
  let epoch = 0
  let refreshSeq = 0
  /** 初始加载在途时到达的 digest → loadInitial 成功后补偿调度。 */
  let pendingDigest = false
  let digestTimer: ReturnType<typeof setTimeout> | null = null
  let lastFetchAt = 0

  function dirValue(): string | undefined {
    const d = opts.directory?.value
    return typeof d === 'string' && d !== '' ? d : undefined
  }

  function cancelDigestTimer(): void {
    if (digestTimer !== null) {
      clearTimeout(digestTimer)
      digestTimer = null
    }
  }

  /**
   * 锚点合并：fresh（最新首页）+ 旧列表中「比 fresh 最旧重叠消息更旧」的部分
   * （深层翻页数据）。已展开消息按 id 用旧 full 对象替换 fresh skeleton。
   * 无重叠（如一次性涌入 >50 条新消息）→ 全量保留旧列表在前（旧消息更旧）。
   */
  function mergeFirstPage(fresh: MessageSkeleton[]): MessageSkeleton[] {
    const old = messages.value
    if (old.length === 0) return fresh
    const oldById = new Map<string, MessageSkeleton>()
    for (const m of old) {
      const id = midOf(m)
      if (id !== undefined && !oldById.has(id)) oldById.set(id, m)
    }
    const freshIds = new Set<string>()
    for (const m of fresh) {
      const id = midOf(m)
      if (id !== undefined) freshIds.add(id)
    }
    let olderKeep = old
    for (const m of fresh) {
      const id = midOf(m)
      if (id !== undefined && oldById.has(id)) {
        olderKeep = old.slice(0, old.indexOf(oldById.get(id)!))
        break
      }
    }
    const older = olderKeep.filter((m) => {
      const id = midOf(m)
      return id === undefined || !freshIds.has(id)
    })
    const head = fresh.map((m) => {
      const id = midOf(m)
      return id !== undefined && expanded.value.has(id) ? (oldById.get(id) ?? m) : m
    })
    return [...older, ...head]
  }

  async function loadInitial(): Promise<void> {
    if (loading.value) return // 防重入
    const gen = epoch
    loading.value = true
    error.value = null
    lastFetchAt = Date.now()
    const q: MessagesQuery = { limit: PAGE_LIMIT, directory: dirValue() }
    try {
      const page = await getMessages(sessionId.value, q)
      if (gen !== epoch) return
      messages.value = page.items
      nextCursor = page.nextCursor
      hasMore.value = page.nextCursor !== null
      pagedDeep = false
      loaded = true
      // 在途期间到达的 digest/resync：刚完成的快照可能早于服务端变更 → 补偿再刷一次。
      if (pendingDigest) {
        pendingDigest = false
        scheduleRefresh()
      }
    } catch (err) {
      if (gen !== epoch) return
      error.value = errMsg(err)
    } finally {
      if (gen === epoch) loading.value = false
    }
  }

  async function loadMore(): Promise<void> {
    if (loadingMore.value || !hasMore.value || nextCursor === null) return // 防重入
    const gen = epoch
    loadingMore.value = true
    const q: MessagesQuery = { before: nextCursor, limit: PAGE_LIMIT, directory: dirValue() }
    try {
      const page = await getMessages(sessionId.value, q)
      if (gen !== epoch) return
      const seen = new Set<string>()
      for (const m of messages.value) {
        const id = midOf(m)
        if (id !== undefined) seen.add(id)
      }
      const older = page.items.filter((m) => {
        const id = midOf(m)
        return id === undefined || !seen.has(id)
      })
      messages.value = [...older, ...messages.value] // 更旧 → 前插（视觉旧在上）
      nextCursor = page.nextCursor
      hasMore.value = page.nextCursor !== null
      pagedDeep = true
    } catch (err) {
      if (gen !== epoch) return
      error.value = errMsg(err) // 列表保持旧数据；hasMore 不变 → 按钮仍在可重试
    } finally {
      if (gen === epoch) loadingMore.value = false
    }
  }

  async function refresh(): Promise<void> {
    if (loading.value) return
    const gen = epoch
    const seq = ++refreshSeq
    lastFetchAt = Date.now()
    const q: MessagesQuery = { limit: PAGE_LIMIT, directory: dirValue() }
    try {
      const page = await getMessages(sessionId.value, q)
      if (gen !== epoch || seq !== refreshSeq) return
      messages.value = mergeFirstPage(page.items)
      if (!pagedDeep) {
        // 从未深翻页：首页游标随最新快照更新；已深翻页则保留深层游标。
        nextCursor = page.nextCursor
        hasMore.value = page.nextCursor !== null
      }
      loaded = true
      error.value = null
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return
      error.value = errMsg(err) // 刷新失败不动列表（stale-but-valid）
    }
  }

  async function expandMessage(mid: string, directory?: string): Promise<void> {
    if (mid === '' || expanded.value.has(mid) || expanding.value.has(mid)) return // 防重
    const gen = epoch
    expanding.value = new Set(expanding.value).add(mid)
    if (expandErrors.value[mid] !== undefined) {
      const next = { ...expandErrors.value }
      delete next[mid]
      expandErrors.value = next
    }
    try {
      const dir = typeof directory === 'string' && directory !== '' ? directory : dirValue()
      const full = await getMessageFull(sessionId.value, mid, dir)
      if (gen !== epoch) return
      expanded.value = new Set(expanded.value).add(mid)
      const idx = messages.value.findIndex((m) => midOf(m) === mid)
      if (idx !== -1) {
        const next = messages.value.slice()
        next[idx] = full // full 整体替换 skeleton（parts 含全量文本）
        messages.value = next
      }
    } catch (err) {
      if (gen !== epoch) return
      expandErrors.value = { ...expandErrors.value, [mid]: errMsg(err) } // R4：独立错误态
    } finally {
      if (gen === epoch) {
        const s = new Set(expanding.value)
        s.delete(mid)
        expanding.value = s
      }
    }
  }

  /**
   * trailing 节流 ≤1/5s（复用 useSessionList 模式）：窗口内多次 digest/resync
   * 合并为一次（共用窗口——resync 不比 digest 更急迫，风暴不逐帧全量恢复）。
   */
  function scheduleRefresh(): void {
    if (digestTimer !== null) return // 已在窗口内 → 合并
    const wait = Math.max(0, DIGEST_THROTTLE_MS - (Date.now() - lastFetchAt))
    digestTimer = setTimeout(() => {
      digestTimer = null
      if (loading.value) {
        pendingDigest = true // 初始加载在途：完成后补偿
        return
      }
      if (!loaded) void loadInitial() // 初始曾失败 → resync/digest 驱动整页重试
      else void refresh()
    }, wait)
  }

  function onDigest(payload: DigestPayload): void {
    if (payload.sessionID !== sessionId.value) return // 他会话忽略
    scheduleRefresh()
  }

  /**
   * server.connected / resync 帧（M1 出口「断网重连恢复」）：与 digest 共用
   * 节流窗口，动作同为首页 refresh（锚点合并，已展开 full 与深层游标不动）；
   * 初始加载失败时（loaded=false，列表空、无状态可保）升级为整页 loadInitial。
   * 不做全量重载的理由：会话日志 append-only，断连丢失的帧只影响最新尾部；
   * 全量重载会丢弃深层翻页数据与展开状态，收益为零。
   */
  function onResync(): void {
    scheduleRefresh()
  }

  function resetForNewSession(): void {
    epoch += 1
    cancelDigestTimer()
    pendingDigest = false
    loaded = false
    pagedDeep = false
    nextCursor = null
    messages.value = []
    expanded.value = new Set()
    expanding.value = new Set()
    expandErrors.value = {}
    hasMore.value = false
    error.value = null
    loading.value = false
    loadingMore.value = false
  }

  watch(sessionId, () => {
    resetForNewSession()
    void loadInitial()
  })

  onScopeDispose(cancelDigestTimer)

  // 创建即冷启动拉取（与 useSessionList 同款；ready 门控由集成层负责）。
  void loadInitial()

  return {
    messages,
    loading,
    loadingMore,
    error,
    hasMore,
    expanded,
    expanding,
    expandErrors,
    loadInitial,
    loadMore,
    refresh,
    expandMessage,
    onDigest,
    onResync,
  }
}
