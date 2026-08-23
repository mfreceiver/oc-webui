import { computed, type ComputedRef, type Ref } from 'vue'
import type { SessionSkeleton, SessionTokenColumns } from '../../api/protocol'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import { sessionKey, type CompositeStatus, type SessionIndexStore, type SessionKey, type SessionListItem, type SessionListStatus } from './sessionIndexStore'

export interface SessionIndexSelectors {
  sessions: ComputedRef<SessionSkeleton[]>
  fullMerged: ComputedRef<SessionSkeleton[]>
  projectGroups: ComputedRef<Record<string, SessionSkeleton[]>>
  statuses: ComputedRef<Record<string, SessionListStatus>>
  activityByKey: ComputedRef<Record<string, number>>
  partial: ComputedRef<string[]>
  compositeStatuses: ComputedRef<ReadonlyMap<SessionKey, CompositeStatus>>
}

function activity(item: SessionListItem): number {
  return item.time.updated ?? item.time.created
}

/** Canonical v4 entity → legacy pane projection. Wave3b panes remain visually unchanged. */
export function projectSessionListItem(item: SessionListItem | SessionSkeleton): SessionSkeleton {
  const time: NonNullable<SessionSkeleton['time']> = {}
  if (item.time?.created !== undefined) time.created = item.time.created
  if (item.time?.updated !== undefined) time.updated = item.time.updated
  if (item.time?.archived != null) time.archived = item.time.archived

  const tokenColumns: SessionTokenColumns = {}
  if ('tokens_input' in item && typeof item.tokens_input === 'number') tokenColumns.input = item.tokens_input
  if ('tokens_output' in item && typeof item.tokens_output === 'number') tokenColumns.output = item.tokens_output
  if ('tokens_reasoning' in item && typeof item.tokens_reasoning === 'number') tokenColumns.reasoning = item.tokens_reasoning
  if ('tokens_cache_read' in item && typeof item.tokens_cache_read === 'number') tokenColumns.cache_read = item.tokens_cache_read
  if ('tokens_cache_write' in item && typeof item.tokens_cache_write === 'number') tokenColumns.cache_write = item.tokens_cache_write

  const result: SessionSkeleton = {
    id: item.id,
    directory: item.directory,
    time,
  }
  if (item.title !== undefined) result.title = item.title
  if (item.partial !== undefined) result.partial = item.partial
  if (item.degraded !== undefined) result.degraded = item.degraded
  if (typeof item.parentID === 'string') result.parentID = item.parentID
  if (typeof item.agent === 'string') result.agent = item.agent
  if (typeof item.model === 'string') result.model = item.model
  else if (item.model !== null && item.model !== undefined) result.model = item.model.id
  if (item.summary !== null && item.summary !== undefined) result.summary = item.summary
  if ('tokenColumns' in item && item.tokenColumns !== undefined) result.tokenColumns = item.tokenColumns
  if (Object.keys(tokenColumns).length > 0) result.tokenColumns = tokenColumns
  return result
}

export function createSessionIndexSelectors(store: SessionIndexStore, favorites: Ref<string[]>): SessionIndexSelectors {
  const canonical = computed(() => store.order.flatMap((key) => {
    const item = store.entities.get(key)
    return item === undefined ? [] : [item]
  }).sort((a, b) => activity(b) - activity(a)))
  const fullMerged = computed(() => canonical.value.map(projectSessionListItem))

  const projectGroups = computed(() => {
    const groups: Record<string, SessionSkeleton[]> = {}
    for (const directory of favorites.value) groups[normalizeDirKey(directory)] = []
    for (const item of canonical.value) {
      if (item.parentID !== null || item.time.archived !== null) continue
      const key = normalizeDirKey(item.directory)
      ;(groups[key] ??= []).push(projectSessionListItem(item))
    }
    return groups
  })

  const statuses = computed<Record<string, SessionListStatus>>(() => {
    const result: Record<string, SessionListStatus> = {}
    for (const item of canonical.value) {
      const status = store.statuses.get(item.id)
      if (status !== undefined) result[sessionKey(item.directory, item.id)] = status
    }
    return result
  })
  const activityByKey = computed(() => {
    const result: Record<string, number> = {}
    for (const item of canonical.value) {
      const key = normalizeDirKey(item.directory)
      result[key] = Math.max(result[key] ?? 0, activity(item))
    }
    return result
  })
  const partial = computed(() => [...new Set(canonical.value.filter((item) => item.partial || item.degraded).map((item) => item.directory))])
  const compositeStatuses = computed<ReadonlyMap<SessionKey, CompositeStatus>>(() => {
    const children = new Map<SessionKey, SessionListItem[]>()
    for (const item of canonical.value) {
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
      if (visiting.has(key)) return { selfBusy: store.statuses.get(item.id)?.type === 'busy', busyChildCount: 0, busyChildTitleSamples: [], busyChildOverflowCount: 0 }
      const nextVisiting = new Set(visiting).add(key)
      const busyTitles: string[] = []
      for (const child of children.get(key) ?? []) {
        const childStatus = visit(child, nextVisiting)
        if (childStatus.selfBusy) busyTitles.push(child.title)
        busyTitles.push(...childStatus.busyChildTitleSamples)
        for (let index = 0; index < childStatus.busyChildOverflowCount; index += 1) busyTitles.push('')
      }
      const status = {
        selfBusy: store.statuses.get(item.id)?.type === 'busy',
        busyChildCount: busyTitles.length,
        busyChildTitleSamples: busyTitles.slice(0, 3),
        busyChildOverflowCount: Math.max(0, busyTitles.length - 3),
      }
      result.set(key, status)
      return status
    }
    for (const item of canonical.value) visit(item, new Set())
    return result
  })

  return {
    sessions: computed(() => canonical.value
      .filter((item) => item.parentID === null && item.time.archived === null)
      .map(projectSessionListItem)),
    fullMerged,
    projectGroups,
    statuses,
    activityByKey,
    partial,
    compositeStatuses,
  }
}
