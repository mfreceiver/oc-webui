import { describe, expect, it } from 'vitest'
import { createSessionDrafts } from './useSessionDrafts'

describe('createSessionDrafts', () => {
  it('按 directory+sessionID 恢复草稿并执行 LRU 淘汰', () => {
    const drafts = createSessionDrafts(2)
    drafts.save('/a', 'same', 'A')
    drafts.save('/b', 'same', 'B')
    expect(drafts.restore('/a', 'same')).toBe('A')

    drafts.save('/c', 'third', 'C')
    expect(drafts.restore('/b', 'same')).toBe('')
    expect(drafts.restore('/a', 'same')).toBe('A')
    expect(drafts.restore('/c', 'third')).toBe('C')
  })
})
