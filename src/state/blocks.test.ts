import { describe, expect, it } from 'vitest'
import { normalizePart } from './normalizer'
import { buildBlocks } from './blocks'

describe('buildBlocks thin placeholders', () => {
  it('filters thin placeholder parts without depending on their text', () => {
    const legacyPlaceholder = normalizePart({
      id: 'thin_placeholder_m1',
      sessionID: 's1',
      messageID: 'm1',
      type: 'text',
      text: '[内容已折叠，点开查看]',
    })
    const emptyPlaceholder = normalizePart({
      id: 'thin_placeholder_m2',
      sessionID: 's1',
      messageID: 'm1',
      type: 'text',
      text: '',
    })
    const actual = normalizePart({
      id: 'actual',
      sessionID: 's1',
      messageID: 'm1',
      type: 'text',
      text: '真实回复',
    })

    expect(buildBlocks([legacyPlaceholder, emptyPlaceholder], 'live')).toEqual([])
    expect(buildBlocks([legacyPlaceholder, actual], 'live')).toMatchObject([
      { id: 'actual', kind: 'text', text: '真实回复' },
    ])
    expect(JSON.stringify(buildBlocks([legacyPlaceholder, actual], 'live')))
      .not.toContain('[内容已折叠，点开查看]')
  })
})
