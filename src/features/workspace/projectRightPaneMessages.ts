import type { MessageSkeleton as AuthorityMessageSkeleton } from '../../api/contracts/messages'
import type {
  ExpandRef as PaneExpandRef,
  MessageSkeleton as PaneMessageSkeleton,
} from '../../api/protocol'

function projectDiffRefs(message: AuthorityMessageSkeleton): PaneExpandRef[] {
  return (message.info.expandRefs ?? [])
    .filter((ref) => ref.category === 'info_summary_diffs')
    .map((ref) => ({
      category: 'info_summary_diffs',
      messageID: ref.messageID,
      ...(ref.partID === undefined ? {} : { partID: ref.partID }),
      href: ref.href,
    }))
}

/** Narrow adapter for the read-only Wave3b pane boundary. */
export function projectRightPaneMessages(
  messages: readonly AuthorityMessageSkeleton[],
): PaneMessageSkeleton[] {
  return messages.map((message) => {
    const expandRefs = projectDiffRefs(message)
    return {
      info: {
        id: message.info.id,
        role: message.info.role,
        ...(expandRefs.length === 0 ? {} : { expandRefs }),
      },
      parts: [],
    }
  })
}
