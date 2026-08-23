import { effectScope, getCurrentScope, onScopeDispose, shallowRef, type EffectScope, type ShallowRef } from 'vue'
import type { GlobalErrorProperties } from '../api/contracts'
import type { GlobalErrorEvent } from './domain'

export interface GlobalErrorRecord extends GlobalErrorProperties {
  eventID: string
}

export interface ErrorSnapshot {
  workspaceErrors: ReadonlyMap<string, readonly GlobalErrorRecord[]>
  applicationErrors: readonly GlobalErrorRecord[]
}

function emptySnapshot(): ErrorSnapshot {
  return { workspaceErrors: new Map(), applicationErrors: [] }
}

export class ErrorStore {
  readonly snapshot: ShallowRef<ErrorSnapshot>
  private readonly scope: EffectScope
  private disposed = false

  constructor() {
    this.scope = effectScope(true)
    this.snapshot = this.scope.run(() => shallowRef(emptySnapshot()))!
    if (getCurrentScope() !== undefined) onScopeDispose(() => this.dispose())
  }

  applyEvent(event: GlobalErrorEvent): boolean {
    if (this.disposed) return false
    if (this.hasGlobalEvent(event.eventID)) return false
    const { type: _type, ...record } = event
    if (event.directory === undefined) {
      this.snapshot.value = {
        ...this.snapshot.value,
        applicationErrors: [...this.snapshot.value.applicationErrors, record],
      }
      return true
    }
    const workspaceErrors = new Map(this.snapshot.value.workspaceErrors)
    workspaceErrors.set(event.directory, [...(workspaceErrors.get(event.directory) ?? []), record])
    this.snapshot.value = { ...this.snapshot.value, workspaceErrors }
    return true
  }

  workspace(directory: string): readonly GlobalErrorRecord[] {
    return this.snapshot.value.workspaceErrors.get(directory) ?? []
  }

  private hasGlobalEvent(eventID: string): boolean {
    if (this.snapshot.value.applicationErrors.some((error) => error.eventID === eventID)) return true
    for (const errors of this.snapshot.value.workspaceErrors.values()) {
      if (errors.some((error) => error.eventID === eventID)) return true
    }
    return false
  }

  dismiss(eventID: string): void {
    const current = this.snapshot.value
    const applicationErrors = current.applicationErrors.filter((error) => error.eventID !== eventID)
    const workspaceErrors = new Map<string, readonly GlobalErrorRecord[]>()
    for (const [directory, errors] of current.workspaceErrors) {
      const remaining = errors.filter((error) => error.eventID !== eventID)
      if (remaining.length > 0) workspaceErrors.set(directory, remaining)
    }
    if (applicationErrors.length === current.applicationErrors.length && workspaceErrors.size === current.workspaceErrors.size
      && [...workspaceErrors].every(([key, value]) => value.length === current.workspaceErrors.get(key)?.length)) return
    this.snapshot.value = { ...current, applicationErrors, workspaceErrors }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.scope.stop()
  }
}
