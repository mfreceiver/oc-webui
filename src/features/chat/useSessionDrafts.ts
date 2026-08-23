function key(directory: string, sessionID: string): string { return `${directory}\u0000${sessionID}` }

export interface SessionDrafts {
  save(directory: string, sessionID: string, text: string): void
  restore(directory: string, sessionID: string): string
  remove(directory: string, sessionID: string): void
}

export function createSessionDrafts(capacity = 100): SessionDrafts {
  const limit = Math.max(1, Math.floor(capacity))
  const cache = new Map<string, string>()
  function touch(id: string, value: string): void {
    cache.delete(id); cache.set(id, value)
    while (cache.size > limit) cache.delete(cache.keys().next().value as string)
  }
  return {
    save(directory, sessionID, text) { const id = key(directory, sessionID); if (text === '') cache.delete(id); else touch(id, text) },
    restore(directory, sessionID) { const id = key(directory, sessionID); const value = cache.get(id) ?? ''; if (value !== '') touch(id, value); return value },
    remove(directory, sessionID) { cache.delete(key(directory, sessionID)) },
  }
}

export const sessionDrafts = createSessionDrafts()
