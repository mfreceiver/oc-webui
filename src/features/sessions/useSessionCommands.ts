import { shallowRef, type ShallowRef } from 'vue'
import { abortSession, archiveSession, createSession, deleteSession, forkSession, getChildren, revertSession, updateSession } from '../../api/resources/sessions'

export type ConfirmationKind = 'archive' | 'delete' | 'abort-subtree'
export interface SessionConfirmation { kind: ConfirmationKind; sessionID: string; directory: string; title: string; ids: readonly string[] }
export interface SessionCommandResult { succeeded: number; failed: number; total: number }
export interface SessionCommandDependencies {
  archiveSession?: typeof archiveSession
  deleteSession?: typeof deleteSession
  abortSession?: typeof abortSession
  createSession?: typeof createSession
  updateSession?: typeof updateSession
  forkSession?: typeof forkSession
  revertSession?: typeof revertSession
  collectSubtree?: (rootID: string, directory: string) => Promise<{ ids: string[]; failedParentIds: string[] }>
  navigateToSession?: (sessionID: string, directory: string) => Promise<void> | void
}

async function defaultCollect(rootID: string, directory: string): Promise<{ ids: string[]; failedParentIds: string[] }> {
  const ids = [rootID]; const failedParentIds: string[] = []; const seen = new Set(ids); let cursor = [rootID]
  while (cursor.length > 0) {
    const next: string[] = []
    const settled = await Promise.allSettled(cursor.map((id) => getChildren(id, { directory })))
    settled.forEach((result, index) => {
      if (result.status === 'rejected') { failedParentIds.push(cursor[index]!); return }
      for (const child of result.value) { if (!seen.has(child.id)) { seen.add(child.id); ids.push(child.id); next.push(child.id) } }
    })
    cursor = next
  }
  return { ids, failedParentIds }
}

export interface SessionCommands {
  confirmation: ShallowRef<SessionConfirmation | null>
  request(input: Omit<SessionConfirmation, 'ids'> & { ids?: readonly string[] }): void
  requestSubtree(kind: 'archive' | 'delete', rootID: string, directory: string, title: string): Promise<void>
  requestAbortSubtree(rootID: string, directory: string, title: string): Promise<void>
  cancel(): void
  confirm(): Promise<SessionCommandResult | null>
  rename(sessionID: string, directory: string, title: string): Promise<void>
  create(directory: string, title?: string): ReturnType<typeof createSession>
  fork(sessionID: string, directory: string, messageID?: string): Promise<void>
  revert(sessionID: string, directory: string, messageID: string): Promise<void>
  abort(sessionID: string, directory: string): Promise<void>
}

export function createSessionCommands(dependencies: SessionCommandDependencies = {}): SessionCommands {
  const confirmation = shallowRef<SessionConfirmation | null>(null)
  let confirmationGeneration = 0
  const archive = dependencies.archiveSession ?? archiveSession
  const remove = dependencies.deleteSession ?? deleteSession
  const abort = dependencies.abortSession ?? abortSession
  const create = dependencies.createSession ?? createSession
  const update = dependencies.updateSession ?? updateSession
  const fork = dependencies.forkSession ?? forkSession
  const revert = dependencies.revertSession ?? revertSession
  const collect = dependencies.collectSubtree ?? defaultCollect
  const navigateToSession = dependencies.navigateToSession ?? (async (sessionID: string, directory: string) => {
    const { default: router } = await import('../../router')
    await router.push({ name: 'session-chat', params: { sessionId: sessionID }, query: { directory } })
  })
  return {
    confirmation,
    request(input) { confirmationGeneration += 1; confirmation.value = { ...input, ids: input.ids ?? [input.sessionID] } },
    async requestSubtree(kind, rootID, directory, title) {
      const generation = ++confirmationGeneration
      const result = await collect(rootID, directory)
      if (generation !== confirmationGeneration) return
      confirmation.value = { kind, sessionID: rootID, directory, title, ids: result.ids }
    },
    async requestAbortSubtree(rootID, directory, title) {
      const generation = ++confirmationGeneration
      const result = await collect(rootID, directory)
      if (generation !== confirmationGeneration) return
      confirmation.value = { kind: 'abort-subtree', sessionID: rootID, directory, title, ids: result.ids }
    },
    cancel() { confirmationGeneration += 1; confirmation.value = null },
    async confirm() {
      confirmationGeneration += 1
      const pending = confirmation.value; confirmation.value = null; if (pending === null) return null
      const operations = pending.kind === 'archive'
        ? pending.ids.map((id) => archive(id, { directory: pending.directory }, { time: { archived: Date.now() } }))
        : pending.kind === 'delete'
          ? pending.ids.map((id) => remove(id, { directory: pending.directory }))
          : pending.ids.map((id) => abort(id, { directory: pending.directory }))
      const results = await Promise.allSettled(operations)
      const failed = results.filter((result) => result.status === 'rejected').length
      return { succeeded: results.length - failed, failed, total: results.length }
    },
    rename(sessionID, directory, title) { return update(sessionID, { title }, { directory }) },
    create(directory, title) { return create(title === undefined ? {} : { title }, { directory }) },
    async fork(sessionID, directory, messageID) {
      const result = await fork(sessionID, messageID === undefined ? {} : { messageID }, { directory })
      await navigateToSession(result.id, directory)
    },
    revert(sessionID, directory, messageID) { return revert(sessionID, { messageID }, { directory }) },
    abort(sessionID, directory) { return abort(sessionID, { directory }) },
  }
}
