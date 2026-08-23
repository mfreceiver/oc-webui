import { reactive } from 'vue'
import type { ProviderErrorShape } from '../../api/protocol'
import type { SessionSkeletonV4, SessionStatus, SessionsResult } from '../../api/contracts'

export type SessionKey = `${string}\u0000${string}`

export function sessionKey(directory: string, sessionID: string): SessionKey {
  return `${directory}\u0000${sessionID}`
}

export type SessionListItem = SessionSkeletonV4
export type SessionListStatus = SessionStatus & { lastError?: ProviderErrorShape | string }

export interface CompositeStatus {
  selfBusy: boolean
  busyChildCount: number
  busyChildTitleSamples: string[]
  busyChildOverflowCount: number
}

export interface SessionIndexStore {
  readonly entities: Map<SessionKey, SessionListItem>
  readonly order: SessionKey[]
  readonly statuses: Map<string, SessionListStatus>
  nextCursor: string | null
  complete: boolean
  degraded: boolean
  commitPage(page: SessionsResult, replace: boolean): void
  upsert(items: readonly SessionListItem[]): void
  remove(directory: string, sessionID: string): void
  updateTitle(directory: string, sessionID: string, title: string): void
  replaceStatuses(statuses: Readonly<Record<string, SessionStatus>>): void
  setStatus(sessionID: string, status: SessionListStatus): void
}

export function createSessionIndexStore(): SessionIndexStore {
  const entities = reactive(new Map<SessionKey, SessionListItem>())
  const order = reactive<SessionKey[]>([])
  const statuses = reactive(new Map<string, SessionListStatus>())
  const metadata = reactive({ nextCursor: null as string | null, complete: false, degraded: false })

  function upsert(items: readonly SessionListItem[]): void {
    for (const item of items) {
      const key = sessionKey(item.directory, item.id)
      if (!entities.has(key)) order.push(key)
      entities.set(key, item)
    }
  }

  return {
    entities,
    order,
    statuses,
    get nextCursor() { return metadata.nextCursor },
    set nextCursor(value) { metadata.nextCursor = value },
    get complete() { return metadata.complete },
    set complete(value) { metadata.complete = value },
    get degraded() { return metadata.degraded },
    set degraded(value) { metadata.degraded = value },
    commitPage(page, replace) {
      if (replace) {
        entities.clear()
        order.splice(0)
      }
      upsert(page.items)
      metadata.nextCursor = page.nextCursor
      metadata.complete = page.complete
      metadata.degraded = page.degraded
    },
    upsert,
    remove(directory, sessionID) {
      const key = sessionKey(directory, sessionID)
      if (!entities.delete(key)) return
      const index = order.indexOf(key)
      if (index >= 0) order.splice(index, 1)
      if (![...entities.values()].some((item) => item.id === sessionID)) statuses.delete(sessionID)
    },
    updateTitle(directory, sessionID, title) {
      const key = sessionKey(directory, sessionID)
      const item = entities.get(key)
      if (item !== undefined) entities.set(key, { ...item, title })
    },
    replaceStatuses(next) {
      statuses.clear()
      for (const [id, status] of Object.entries(next)) statuses.set(id, status)
    },
    setStatus(sessionID, status) { statuses.set(sessionID, status) },
  }
}
