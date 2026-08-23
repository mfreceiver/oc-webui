import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { getSessionDetails, getSessionStatus, listSessions } from '../../api/resources/sessions'
import type { SessionDigestEvent } from '../../sse'
import { createSessionIndexSelectors } from './sessionSelectors'
import { createSessionIndexStore, type SessionListStatus } from './sessionIndexStore'

interface SessionIndexDependencies {
  listSessions: typeof listSessions
  getSessionStatus: typeof getSessionStatus
  getSessionDetails: typeof getSessionDetails
}

export interface UseSessionIndexOptions {
  favorites: Ref<string[]>
  dependencies?: Partial<SessionIndexDependencies>
  immediate?: boolean
  limit?: number
}

function favoriteSet(items: readonly string[]): Set<string> {
  return new Set(items.map((item) => item.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean))
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const value of a) if (!b.has(value)) return false
  return true
}

export function useSessionIndex(options: UseSessionIndexOptions) {
  const dependencies: SessionIndexDependencies = {
    listSessions: options.dependencies?.listSessions ?? listSessions,
    getSessionStatus: options.dependencies?.getSessionStatus ?? getSessionStatus,
    getSessionDetails: options.dependencies?.getSessionDetails ?? getSessionDetails,
  }
  const store = createSessionIndexStore()
  const selectors = createSessionIndexSelectors(store, options.favorites)
  const loading = ref(false)
  const error = ref<string | null>(null)
  let generation = 0
  let controller: AbortController | null = null
  let favoritesSnapshot = favoriteSet(options.favorites.value)

  async function refresh(): Promise<void> {
    const current = ++generation
    controller?.abort()
    controller = new AbortController()
    loading.value = true
    error.value = null
    const [page, statuses] = await Promise.allSettled([
      dependencies.listSessions({ limit: options.limit ?? 50 }, { signal: controller.signal }),
      dependencies.getSessionStatus({ signal: controller.signal }),
    ])
    if (current !== generation) return
    if (page.status === 'fulfilled') store.commitPage(page.value, true)
    else error.value = page.reason instanceof Error ? page.reason.message : String(page.reason)
    if (statuses.status === 'fulfilled') store.replaceStatuses(statuses.value)
    loading.value = false
  }

  async function loadMore(): Promise<void> {
    const cursor = store.nextCursor
    if (cursor === null || loading.value) return
    const current = ++generation
    controller?.abort()
    controller = new AbortController()
    loading.value = true
    error.value = null
    try {
      const page = await dependencies.listSessions({ cursor, limit: options.limit ?? 50 }, { signal: controller.signal })
      if (current === generation) store.commitPage(page, false)
    } catch (reason) {
      if (current === generation) error.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (current === generation) loading.value = false
    }
  }

  function onDigest(payload: SessionDigestEvent): void {
    const directory = typeof payload.directory === 'string' ? payload.directory : null
    if (payload.deleted === true && directory !== null) {
      ++generation
      controller?.abort()
      controller = null
      loading.value = false
      store.remove(directory, payload.sessionID)
      return
    }
    if (payload.status === 'busy' || payload.status === 'idle' || payload.status === 'retry') {
      const status: SessionListStatus = payload.status === 'busy' && payload.lastError != null
        ? { type: payload.status, lastError: payload.lastError }
        : { type: payload.status }
      store.setStatus(payload.sessionID, status)
    }
    if (payload.changed !== undefined && payload.changed.length > 0) {
      const current = ++generation
      controller?.abort()
      const detailsController = new AbortController()
      controller = detailsController
      loading.value = false
      void dependencies.getSessionDetails(payload.changed, { signal: detailsController.signal }).then((result) => {
        if (current === generation) store.upsert(result.sessions)
      }).catch(() => {}).finally(() => {
        if (current === generation) controller = null
      })
      return
    }
    void refresh()
  }

  watch(options.favorites, (next) => {
    const normalized = favoriteSet(next)
    if (sameSet(normalized, favoritesSnapshot)) return
    favoritesSnapshot = normalized
    ++generation
    controller?.abort()
    void refresh()
  }, { flush: 'sync', deep: true })

  if (options.immediate !== false) void refresh()
  onScopeDispose(() => { ++generation; controller?.abort() })

  return {
    store,
    ...selectors,
    loading,
    error,
    degraded: computed(() => store.degraded),
    hasMore: computed(() => store.nextCursor !== null),
    topologyComplete: computed(() => store.complete),
    refresh,
    loadMore,
    onDigest,
    onResync: refresh,
    updateLocalTitle(directory: string, sessionID: string, title: string) {
      store.updateTitle(directory, sessionID, title)
    },
  }
}
