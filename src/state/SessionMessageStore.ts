import { effectScope, getCurrentScope, onScopeDispose, shallowRef, type EffectScope, type ShallowRef } from 'vue'
import type { DomainEvent, SessionSnapshot } from './domain'
import { createSessionSnapshot, sessionKey } from './domain'
import { reduceMessage } from './messageReducer'

export class SessionMessageStore {
  readonly snapshot: ShallowRef<SessionSnapshot>
  readonly directory: string
  readonly sessionID: string
  readonly key: string
  private readonly scope: EffectScope
  private disposed = false

  constructor(directory: string, sessionID: string) {
    this.directory = directory
    this.sessionID = sessionID
    this.key = sessionKey(directory, sessionID)
    this.scope = effectScope(true)
    this.snapshot = this.scope.run(() => shallowRef(createSessionSnapshot(directory, sessionID)))!
    if (getCurrentScope() !== undefined) onScopeDispose(() => this.dispose())
  }

  get clock(): number {
    return this.snapshot.value.clock
  }

  dispatch(event: DomainEvent): boolean {
    if (this.disposed) return false
    const current = this.snapshot.value
    const next = reduceMessage(current, event)
    const changed = next !== current
    if (changed) this.snapshot.value = next
    return changed
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.scope.stop()
  }
}

export class SessionMessageStoreRegistry {
  private readonly stores = new Map<string, SessionMessageStore>()
  private disposed = false

  constructor() {
    if (getCurrentScope() !== undefined) onScopeDispose(() => this.dispose())
  }

  get(directory: string, sessionID: string): SessionMessageStore {
    if (this.disposed) throw new Error('SessionMessageStoreRegistry is disposed')
    const key = sessionKey(directory, sessionID)
    const existing = this.stores.get(key)
    if (existing !== undefined) return existing
    const store = new SessionMessageStore(directory, sessionID)
    this.stores.set(key, store)
    return store
  }

  delete(directory: string, sessionID: string): void {
    const key = sessionKey(directory, sessionID)
    this.stores.get(key)?.dispose()
    this.stores.delete(key)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const store of this.stores.values()) store.dispose()
    this.stores.clear()
  }
}
