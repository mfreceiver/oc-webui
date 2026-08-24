import { computed, type ComputedRef, type Ref } from 'vue'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import { sessionKey, type CompositeStatus, type SessionIndexStore, type SessionKey, type SessionListItem, type SessionListStatus } from './sessionIndexStore'

const RECENT_LIMIT = 10

export interface SessionIndexSelectors {
  sessions: ComputedRef<SessionListItem[]>
  fullMerged: ComputedRef<SessionListItem[]>
  projectGroups: ComputedRef<Record<string, SessionListItem[]>>
  statuses: ComputedRef<Record<string, SessionListStatus>>
  activityByKey: ComputedRef<Record<string, number>>
  partial: ComputedRef<string[]>
  compositeStatuses: ComputedRef<ReadonlyMap<SessionKey, CompositeStatus>>
  childActivityOf(directory: string, rootSessionID: string): number | null
  rootSessionIDOf(directory: string, sessionID: string): string | null
}

function activity(item: SessionListItem): number {
  return item.time.updated ?? item.time.created
}

/** Canonical v4 entities are already the pane model in the terminal rewrite. */
export function projectSessionListItem(item: SessionListItem): SessionListItem {
  return item
}

function orderedItems(store: SessionIndexStore): SessionListItem[] {
  return store.order.flatMap((key) => {
    const item = store.entities.get(key)
    return item === undefined ? [] : [item]
  })
}

export function createSessionIndexSelectors(
  rootStore: SessionIndexStore,
  favorites: Ref<string[]>,
  topologyStore: SessionIndexStore = rootStore,
): SessionIndexSelectors {
  const rootCanonical = computed(() => orderedItems(rootStore)
    .filter((item) => item.parentID === null)
    .sort((a, b) => activity(b) - activity(a)))
  const topologyCanonical = computed(() => orderedItems(topologyStore))
  const topologyByKey = computed(() => new Map(
    topologyCanonical.value.map((item) => [sessionKey(item.directory, item.id), item]),
  ))
  const fullMerged = computed(() => rootCanonical.value.map(projectSessionListItem))
  const favoriteKeys = computed(() => new Set(favorites.value.map(normalizeDirKey)))

  /** 子会话沿 topology 父链解析到所属根；根自身或断链返回 null。 */
  function rootSessionIDOf(directory: string, sessionID: string): string | null {
    const startKey = sessionKey(directory, sessionID)
    const start = topologyByKey.value.get(startKey) ?? rootStore.entities.get(startKey)
    if (start === undefined || start.parentID === null) return null

    const seen = new Set<SessionKey>([startKey])
    let parentID: string | null = start.parentID
    while (parentID !== null) {
      const parentKey = sessionKey(directory, parentID)
      if (seen.has(parentKey)) return null
      seen.add(parentKey)
      const parent = rootStore.entities.get(parentKey) ?? topologyByKey.value.get(parentKey)
      if (parent === undefined) return null
      if (parent.parentID === null || rootStore.entities.has(parentKey)) return parent.id
      parentID = parent.parentID
    }
    return null
  }

  /** 每个根的后代最大活动时间；拓扑通道缺失父链时只接受能落到 rootStore 的链。 */
  const childActivityByRoot = computed(() => {
    const result = new Map<SessionKey, number>()
    for (const item of topologyCanonical.value) {
      if (item.parentID === null) continue
      const rootSessionID = rootSessionIDOf(item.directory, item.id)
      if (rootSessionID === null) continue
      const rootKey = sessionKey(item.directory, rootSessionID)
      result.set(rootKey, Math.max(result.get(rootKey) ?? 0, activity(item)))
    }
    return result
  })

  function effectiveActivity(item: SessionListItem): number {
    return Math.max(activity(item), childActivityByRoot.value.get(sessionKey(item.directory, item.id)) ?? 0)
  }

  const projectGroups = computed(() => {
    const groups: Record<string, SessionListItem[]> = {}
    for (const directory of favorites.value) groups[normalizeDirKey(directory)] = []
    for (const item of rootCanonical.value) {
      if (item.time.archived !== null) continue
      const key = normalizeDirKey(item.directory)
      ;(groups[key] ??= []).push(projectSessionListItem(item))
    }
    for (const items of Object.values(groups)) {
      items.sort((a, b) => effectiveActivity(b) - effectiveActivity(a))
    }
    return groups
  })

  const allCanonical = computed(() => {
    const result = new Map<SessionKey, SessionListItem>()
    for (const item of topologyCanonical.value) result.set(sessionKey(item.directory, item.id), item)
    for (const item of rootCanonical.value) result.set(sessionKey(item.directory, item.id), item)
    return [...result.values()]
  })

  const statuses = computed<Record<string, SessionListStatus>>(() => {
    const result: Record<string, SessionListStatus> = {}
    for (const item of allCanonical.value) {
      const status = rootStore.statuses.get(item.id)
      if (status !== undefined) result[sessionKey(item.directory, item.id)] = status
    }
    return result
  })
  const activityByKey = computed(() => {
    const result: Record<string, number> = {}
    for (const item of rootCanonical.value) {
      const key = normalizeDirKey(item.directory)
      result[key] = Math.max(result[key] ?? 0, effectiveActivity(item))
    }
    return result
  })
  const partial = computed(() => [...new Set(rootCanonical.value
    .filter((item) => item.partial || item.degraded)
    .map((item) => item.directory))])
  const compositeStatuses = computed<ReadonlyMap<SessionKey, CompositeStatus>>(() => {
    const children = new Map<SessionKey, SessionListItem[]>()
    for (const item of topologyCanonical.value) {
      if (item.parentID === null) continue
      const key = sessionKey(item.directory, item.parentID)
      const list = children.get(key) ?? []
      list.push(item)
      children.set(key, list)
    }
    const result = new Map<SessionKey, CompositeStatus>()
    const visit = (item: SessionListItem, visiting: Set<SessionKey>): CompositeStatus => {
      const key = sessionKey(item.directory, item.id)
      const cached = result.get(key)
      if (cached !== undefined) return cached
      if (visiting.has(key)) {
        return { selfBusy: rootStore.statuses.get(item.id)?.type === 'busy', busyChildCount: 0, busyChildTitleSamples: [], busyChildOverflowCount: 0 }
      }
      const nextVisiting = new Set(visiting).add(key)
      const busyTitles: string[] = []
      for (const child of children.get(key) ?? []) {
        const childStatus = visit(child, nextVisiting)
        if (childStatus.selfBusy) busyTitles.push(child.title)
        busyTitles.push(...childStatus.busyChildTitleSamples)
        for (let index = 0; index < childStatus.busyChildOverflowCount; index += 1) busyTitles.push('')
      }
      const status = {
        selfBusy: rootStore.statuses.get(item.id)?.type === 'busy',
        busyChildCount: busyTitles.length,
        busyChildTitleSamples: busyTitles.slice(0, 3),
        busyChildOverflowCount: Math.max(0, busyTitles.length - 3),
      }
      result.set(key, status)
      return status
    }
    for (const item of allCanonical.value) visit(item, new Set())
    return result
  })

  return {
    sessions: computed(() => rootCanonical.value
      .filter((item) => item.time.archived === null && favoriteKeys.value.has(normalizeDirKey(item.directory)))
      .sort((a, b) => effectiveActivity(b) - effectiveActivity(a))
      .slice(0, RECENT_LIMIT)
      .map(projectSessionListItem)),
    fullMerged,
    projectGroups,
    statuses,
    activityByKey,
    partial,
    compositeStatuses,
    childActivityOf(directory, rootSessionID) {
      return childActivityByRoot.value.get(sessionKey(directory, rootSessionID)) ?? null
    },
    rootSessionIDOf,
  }
}
