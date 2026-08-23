import { describe, expect, it } from 'vitest'
import type { MessageSkeleton } from '../../api/contracts/messages'
import { projectRightPaneMessages } from './projectRightPaneMessages'

describe('projectRightPaneMessages', () => {
  it('preserves summary diff references for the legacy DiffTab boundary', () => {
    const messages: MessageSkeleton[] = [
      {
        info: {
          id: 'message-1',
          sessionID: 'session-1',
          role: 'assistant',
          time: { created: 1 },
          expandRefs: [
            {
              category: 'info_summary_diffs',
              messageID: 'message-1',
              href: '/expand/diff',
            },
          ],
        },
        parts: [],
      },
    ]

    expect(projectRightPaneMessages(messages)).toEqual([
      {
        info: {
          id: 'message-1',
          role: 'assistant',
          expandRefs: [
            {
              category: 'info_summary_diffs',
              messageID: 'message-1',
              href: '/expand/diff',
            },
          ],
        },
        parts: [],
      },
    ])
  })
})
