import type { MessageSyncCoordinator } from './messageSync'
import type { SessionMessageStore } from './SessionMessageStore'

export interface RecoveryOptions {
  pageLimit?: number
  maxPages?: number
  revalidateMessageIDs?: readonly string[]
}

export interface RecoveryResult {
  restoredAnchor: boolean
  pagesRead: number
  stoppedBy: 'anchor' | 'page-budget' | 'cursor-end'
  revalidatedMessageIDs: readonly string[]
  droppedMessageIDs: readonly string[]
}

export interface MessageRecovery {
  resync(options?: RecoveryOptions): Promise<RecoveryResult>
}

export function createMessageRecovery(store: SessionMessageStore, sync: MessageSyncCoordinator): MessageRecovery {
  interface RecoveryContext {
    anchor: string | null
    pageCap: number
    pageLimit: number | null
    revalidateMessageIDs: readonly string[]
  }

  let pendingContext: RecoveryContext | null = null

  async function finish(
    context: RecoveryContext,
    pagesRead: number,
    stoppedBy: RecoveryResult['stoppedBy'],
  ): Promise<RecoveryResult> {
    const authoritative = new Set(store.snapshot.value.order)
    const droppedMessageIDs = context.revalidateMessageIDs.filter((id) => !authoritative.has(id))
    const revalidatedMessageIDs: string[] = []
    for (const id of context.revalidateMessageIDs) {
      if (!authoritative.has(id)) continue
      const result = await sync.syncAuthorityMessage(id)
      if (result.status === 'committed') revalidatedMessageIDs.push(id)
    }
    pendingContext = null
    return {
      restoredAnchor: context.anchor === null || authoritative.has(context.anchor),
      pagesRead,
      stoppedBy,
      revalidatedMessageIDs,
      droppedMessageIDs,
    }
  }

  return {
    async resync(options = {}) {
      const before = store.snapshot.value
      const context = pendingContext ?? {
        anchor: before.order[0] ?? null,
        pageCap: Math.max(1, options.maxPages ?? before.loadedPages),
        pageLimit: options.pageLimit ?? null,
        revalidateMessageIDs: [...(options.revalidateMessageIDs ?? [])],
      }
      pendingContext = context
      const limit = context.pageLimit === null ? {} : { limit: context.pageLimit }
      let pagesRead = 0

      const newest = await sync.readAuthorityPage({ operation: 'recovery', query: limit })
      sync.commitAuthoritySnapshot(newest, 'resync')
      pagesRead += 1
      if (context.anchor === null) {
        return finish(context, pagesRead, 'anchor')
      }
      if (store.snapshot.value.entities[context.anchor] !== undefined) {
        return finish(context, pagesRead, 'anchor')
      }

      while (pagesRead < context.pageCap && store.snapshot.value.nextCursor !== null) {
        const page = await sync.readAuthorityPage({
          operation: 'page',
          query: { before: store.snapshot.value.nextCursor, ...limit },
        })
        sync.commitAuthoritySnapshot(page, 'prepend')
        pagesRead += 1
        if (store.snapshot.value.entities[context.anchor] !== undefined) {
          return finish(context, pagesRead, 'anchor')
        }
      }

      return finish(
        context,
        pagesRead,
        store.snapshot.value.nextCursor === null ? 'cursor-end' : 'page-budget',
      )
    },
  }
}
