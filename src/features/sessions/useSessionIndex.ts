import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import type { SessionSkeletonV4 } from '../../api/contracts/sessions'
import { getSessionDetails, getSessionStatus, listSessions } from '../../api/resources/sessions'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import type { SessionDigestEvent } from '../../sse/control'
import { createSessionIndexStore, sessionKey } from './sessionIndexStore'
import { createSessionIndexSelectors } from './sessionSelectors'

const PAGE_LIMIT = 500
const ROOT_PAGE_MAX = 5
const TOPOLOGY_PAGE_MAX = 10
const RECENT_PER_DIRECTORY = 10
const DETAILS_BATCH_SIZE = 50
const FALLBACK_DELAY_MS = 5_000
const POLL_INTERVAL_MS = 60_000

export type SessionIndexLoadPhase = 'idle' | 'initial' | 'background' | 'append'

export interface SessionIndexDependencies {
  listSessions: typeof listSessions
  getSessionStatus: typeof getSessionStatus
  getSessionDetails: typeof getSessionDetails
}

export interface UseSessionIndexOptions {
  favorites: Ref<string[]>
  /** 兼容旧调用方；双通道固定使用 500，避免重写后首屏 50 条回归。 */
  limit?: number
  immediate?: boolean
  dependencies?: Partial<SessionIndexDependencies>
}

interface PageLoopResult {
  items: SessionSkeletonV4[]
  nextCursor: string | null
  complete: boolean
  degraded: boolean
  capped: boolean
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function mergeItems(items: SessionSkeletonV4[]): SessionSkeletonV4[] {
  const merged = new Map<string, SessionSkeletonV4>()
  for (const item of items) merged.set(sessionKey(item.directory, item.id), item)
  return [...merged.values()]
}

function favoriteSet(items: readonly string[]): Set<string> {
  return new Set(items.map(normalizeDirKey).filter(Boolean))
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const value of a) if (!b.has(value)) return false
  return true
}

export function useSessionIndex(options: UseSessionIndexOptions) {
  const deps: SessionIndexDependencies = {
    listSessions: options.dependencies?.listSessions ?? listSessions,
    getSessionStatus: options.dependencies?.getSessionStatus ?? getSessionStatus,
    getSessionDetails: options.dependencies?.getSessionDetails ?? getSessionDetails,
  }
  const rootIndex = createSessionIndexStore()
  const topologyIndex = createSessionIndexStore()
  const selectors = createSessionIndexSelectors(rootIndex, options.favorites, topologyIndex)
  const loadPhase = ref<SessionIndexLoadPhase>('idle')
  const error = ref<string | null>(null)
  const rootCapped = ref(false)

  let rootController: AbortController | null = null
  let topologyController: AbortController | null = null
  let detailsController: AbortController | null = null
  let rootGeneration = 0
  let topologyGeneration = 0
  let statusGeneration = 0
  let rootInFlight = false
  let fullRefreshInFlight = false
  let detailsRunning = false
  let activeDetailSids: string[] = []
  const pendingChanged = new Set<string>()
  const deletedSids = new Set<string>()
  let favoritesSnapshot = favoriteSet(options.favorites.value)
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let stopped = false

  function favoriteGroupsFull(items: SessionSkeletonV4[]): boolean {
    const favoriteKeys = [...new Set(options.favorites.value.map(normalizeDirKey))]
    if (favoriteKeys.length === 0) return false
    const counts = new Map(favoriteKeys.map((key) => [key, 0]))
    const seen = new Set<string>()
    for (const item of items) {
      if (item.parentID !== null || item.time.archived !== null) continue
      const directory = normalizeDirKey(item.directory)
      if (!counts.has(directory)) continue
      const key = sessionKey(item.directory, item.id)
      if (seen.has(key)) continue
      seen.add(key)
      counts.set(directory, (counts.get(directory) ?? 0) + 1)
    }
    return favoriteKeys.every((key) => (counts.get(key) ?? 0) >= RECENT_PER_DIRECTORY)
  }

  async function fetchRootPages(signal: AbortSignal, cursor: string | null, seed: SessionSkeletonV4[]): Promise<PageLoopResult> {
    const items = [...seed]
    let nextCursor = cursor
    let complete = false
    let degraded = false
    let capped = false
    for (let pageNumber = 0; pageNumber < ROOT_PAGE_MAX; pageNumber += 1) {
      const page = await deps.listSessions({
        parent: 'none',
        limit: PAGE_LIMIT,
        ...(nextCursor === null ? {} : { cursor: nextCursor }),
      }, { signal })
      items.push(...page.items)
      degraded ||= page.degraded
      if (page.complete) {
        complete = true
        nextCursor = null
        break
      }
      nextCursor = page.nextCursor
      if (nextCursor === null) {
        degraded = true
        break
      }
      if (favoriteGroupsFull(items)) {
        capped = true
        break
      }
      if (pageNumber === ROOT_PAGE_MAX - 1) capped = true
    }
    return { items: mergeItems(items), nextCursor, complete, degraded, capped }
  }

  async function fetchTopologyPages(signal: AbortSignal): Promise<PageLoopResult> {
    const items: SessionSkeletonV4[] = []
    let nextCursor: string | null = null
    let complete = false
    let degraded = false
    let capped = false
    for (let pageNumber = 0; pageNumber < TOPOLOGY_PAGE_MAX; pageNumber += 1) {
      const page = await deps.listSessions({
        parent: 'all',
        limit: PAGE_LIMIT,
        ...(nextCursor === null ? {} : { cursor: nextCursor }),
      }, { signal })
      items.push(...page.items)
      degraded ||= page.degraded
      if (page.complete) {
        complete = true
        nextCursor = null
        break
      }
      nextCursor = page.nextCursor
      if (nextCursor === null) {
        degraded = true
        break
      }
      if (pageNumber === TOPOLOGY_PAGE_MAX - 1) {
        capped = true
        degraded = true
      }
    }
    return { items: mergeItems(items), nextCursor, complete, degraded, capped }
  }

  function requeueAndAbortDetails(): void {
    for (const sid of activeDetailSids) pendingChanged.add(sid)
    detailsController?.abort()
  }

  async function refreshRoot(generation: number, signal: AbortSignal): Promise<void> {
    try {
      const result = await fetchRootPages(signal, null, [])
      if (generation !== rootGeneration || signal.aborted) return
      rootIndex.commitPage({
        items: result.items.filter((item) => !deletedSids.has(item.id)),
        nextCursor: result.nextCursor,
        complete: result.complete,
        degraded: result.degraded,
      }, true)
      rootCapped.value = result.capped
      error.value = null
    } catch (cause) {
      if (generation !== rootGeneration || signal.aborted || isAbortError(cause)) return
      rootIndex.commitPage({ items: [], nextCursor: rootIndex.nextCursor, complete: false, degraded: true }, false)
      rootCapped.value = rootIndex.nextCursor !== null
      error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (generation === rootGeneration) {
        rootInFlight = false
        if (loadPhase.value !== 'append') loadPhase.value = 'idle'
        void drainChanged()
      }
    }
  }

  async function refreshTopology(generation: number, signal: AbortSignal): Promise<void> {
    try {
      const result = await fetchTopologyPages(signal)
      if (generation !== topologyGeneration || signal.aborted) return
      topologyIndex.commitPage({
        items: result.items.filter((item) => !deletedSids.has(item.id)),
        nextCursor: result.nextCursor,
        complete: result.complete,
        degraded: result.degraded,
      }, true)
    } catch (cause) {
      if (generation !== topologyGeneration || signal.aborted || isAbortError(cause)) return
      topologyIndex.commitPage({ items: [], nextCursor: topologyIndex.nextCursor, complete: false, degraded: true }, false)
    }
  }

  async function refreshStatus(generation: number, signal: AbortSignal): Promise<void> {
    try {
      const statuses = await deps.getSessionStatus({ signal })
      if (generation === statusGeneration && !signal.aborted) {
        rootIndex.replaceStatuses(Object.fromEntries(
          Object.entries(statuses).filter(([sid]) => !deletedSids.has(sid)),
        ))
      }
    } catch {
      // 状态端点失败不阻塞或清空会话清单。
    }
  }

  async function refresh(): Promise<void> {
    requeueAndAbortDetails()
    rootController?.abort()
    topologyController?.abort()
    rootController = new AbortController()
    topologyController = new AbortController()
    const currentRootGeneration = ++rootGeneration
    const currentTopologyGeneration = ++topologyGeneration
    const currentStatusGeneration = ++statusGeneration
    rootInFlight = true
    fullRefreshInFlight = true
    loadPhase.value = rootIndex.entities.size === 0 ? 'initial' : 'background'

    const rootPromise = refreshRoot(currentRootGeneration, rootController.signal)
    const topologyPromise = refreshTopology(currentTopologyGeneration, topologyController.signal)
    const statusPromise = refreshStatus(currentStatusGeneration, rootController.signal)
    await Promise.allSettled([rootPromise, topologyPromise])
    if (currentRootGeneration === rootGeneration && currentTopologyGeneration === topologyGeneration) {
      fullRefreshInFlight = false
      deletedSids.clear()
      void drainChanged()
    }
    await statusPromise
  }

  async function loadMore(): Promise<void> {
    if (!rootCapped.value || rootIndex.nextCursor === null || rootInFlight || fullRefreshInFlight) return
    requeueAndAbortDetails()
    rootController?.abort()
    rootController = new AbortController()
    const generation = ++rootGeneration
    rootInFlight = true
    loadPhase.value = 'append'
    try {
      const result = await fetchRootPages(rootController.signal, rootIndex.nextCursor, [...rootIndex.entities.values()])
      if (generation !== rootGeneration || rootController.signal.aborted) return
      rootIndex.commitPage({
        items: result.items.filter((item) => !deletedSids.has(item.id)),
        nextCursor: result.nextCursor,
        complete: result.complete,
        degraded: result.degraded,
      }, true)
      rootCapped.value = result.capped
      error.value = null
    } catch (cause) {
      if (generation === rootGeneration && !rootController.signal.aborted && !isAbortError(cause)) {
        rootIndex.commitPage({ items: [], nextCursor: rootIndex.nextCursor, complete: false, degraded: true }, false)
        error.value = cause instanceof Error ? cause.message : String(cause)
      }
    } finally {
      if (generation === rootGeneration) {
        rootInFlight = false
        loadPhase.value = 'idle'
        void drainChanged()
      }
    }
  }

  function removeSid(sid: string): void {
    for (const item of [...rootIndex.entities.values()]) {
      if (item.id === sid) rootIndex.remove(item.directory, sid)
    }
    for (const item of [...topologyIndex.entities.values()]) {
      if (item.id === sid) topologyIndex.remove(item.directory, sid)
    }
    if (![...rootIndex.entities.values(), ...topologyIndex.entities.values()].some((item) => item.id === sid)) {
      rootIndex.statuses.delete(sid)
    }
  }

  async function drainChanged(): Promise<void> {
    if (stopped || rootInFlight || fullRefreshInFlight || detailsRunning || pendingChanged.size === 0) return
    activeDetailSids = [...pendingChanged].slice(0, DETAILS_BATCH_SIZE)
    for (const sid of activeDetailSids) pendingChanged.delete(sid)
    detailsRunning = true
    detailsController = new AbortController()
    const signal = detailsController.signal
    try {
      const result = await deps.getSessionDetails(activeDetailSids, { signal })
      if (signal.aborted) return
      for (const sid of result.missing) removeSid(sid)
      for (const item of result.sessions) {
        if (deletedSids.has(item.id)) continue
        topologyIndex.upsert([item])
        if (item.parentID === null) rootIndex.upsert([item])
      }
    } catch (cause) {
      if (!signal.aborted && !isAbortError(cause)) scheduleFallback()
    } finally {
      detailsRunning = false
      activeDetailSids = []
      detailsController = null
      if (!rootInFlight && pendingChanged.size > 0) void drainChanged()
    }
  }

  function clearFallbackTimer(): void {
    if (fallbackTimer === null) return
    clearTimeout(fallbackTimer)
    fallbackTimer = null
  }

  function scheduleFallback(): void {
    clearFallbackTimer()
    if (typeof document !== 'undefined' && document.hidden) return
    fallbackTimer = setTimeout(() => {
      fallbackTimer = null
      void refresh()
    }, FALLBACK_DELAY_MS)
  }

  function onDigest(event: SessionDigestEvent): void {
    const sid = event.sessionID?.trim()
    if (event.deleted === true && sid !== undefined && sid !== '') {
      deletedSids.add(sid)
      if (activeDetailSids.includes(sid)) {
        for (const activeSid of activeDetailSids) {
          if (activeSid !== sid) pendingChanged.add(activeSid)
        }
        detailsController?.abort()
      }
      pendingChanged.delete(sid)
      removeSid(sid)
      return
    }
    if (sid !== undefined && sid !== '' && (event.status === 'busy' || event.status === 'idle' || event.status === 'retry')) {
      rootIndex.setStatus(sid, event.status === 'busy' && event.lastError != null
        ? { type: event.status, lastError: event.lastError }
        : { type: event.status })
      if ((event.changed?.length ?? 0) === 0) return
    }
    if ((event.changed?.length ?? 0) > 0) {
      for (const changedSid of event.changed ?? []) {
        const normalized = changedSid.trim()
        if (normalized !== '') {
          deletedSids.delete(normalized)
          pendingChanged.add(normalized)
        }
      }
      void drainChanged()
      return
    }
    scheduleFallback()
  }

  function resetIndices(): void {
    rootIndex.entities.clear()
    rootIndex.order.splice(0)
    rootIndex.statuses.clear()
    rootIndex.nextCursor = null
    rootIndex.complete = false
    rootIndex.degraded = false
    topologyIndex.entities.clear()
    topologyIndex.order.splice(0)
    topologyIndex.nextCursor = null
    topologyIndex.complete = false
    topologyIndex.degraded = false
    rootCapped.value = false
    deletedSids.clear()
  }

  function updateLocalTitle(directory: string, sessionID: string, title: string): void {
    rootIndex.updateTitle(directory, sessionID, title)
    topologyIndex.updateTitle(directory, sessionID, title)
  }

  watch(options.favorites, (next) => {
    const normalized = favoriteSet(next)
    if (sameSet(normalized, favoritesSnapshot)) return
    favoritesSnapshot = normalized
    rootController?.abort()
    topologyController?.abort()
    requeueAndAbortDetails()
    rootGeneration += 1
    topologyGeneration += 1
    statusGeneration += 1
    rootInFlight = false
    pendingChanged.clear()
    resetIndices()
    void refresh()
  }, { deep: true, flush: 'sync' })

  function stopPolling(): void {
    if (pollTimer === null) return
    clearInterval(pollTimer)
    pollTimer = null
  }

  function startPolling(): void {
    stopPolling()
    if (typeof document !== 'undefined' && document.hidden) return
    pollTimer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) void refresh()
    }, POLL_INTERVAL_MS)
  }

  function onVisibilityChange(): void {
    if (document.hidden) {
      stopPolling()
      clearFallbackTimer()
      return
    }
    startPolling()
    clearFallbackTimer()
    void refresh()
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
    startPolling()
  }
  if (options.immediate !== false) void refresh()

  onScopeDispose(() => {
    stopped = true
    rootController?.abort()
    topologyController?.abort()
    detailsController?.abort()
    clearFallbackTimer()
    stopPolling()
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
  })

  return {
    store: rootIndex,
    rootIndex,
    topologyIndex,
    loadPhase,
    loading: computed(() => loadPhase.value === 'initial' || loadPhase.value === 'append'),
    error,
    degraded: computed(() => rootIndex.degraded),
    hasMore: computed(() => rootCapped.value && rootIndex.nextCursor !== null),
    /** WorkspaceView 仍以 !topologyComplete 驱动 unknown；加载中视为可信，仅 degraded 才置 false。 */
    topologyComplete: computed(() => !topologyIndex.degraded),
    topologyState: computed(() => ({
      nextCursor: topologyIndex.nextCursor,
      complete: topologyIndex.complete,
      degraded: topologyIndex.degraded,
    })),
    ...selectors,
    refresh,
    loadMore,
    onDigest,
    onResync: scheduleFallback,
    updateLocalTitle,
  }
}
