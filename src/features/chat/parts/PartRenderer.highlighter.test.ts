import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TextUiPart } from '../../../state/blocks'

const h = vi.hoisted(() => ({
  callback: null as ((ready: boolean) => void) | null,
  off: vi.fn(),
  renders: 0,
}))

vi.mock('../../../markdown/renderer', () => ({
  renderMarkdown: (text: string) => `<p data-render="${++h.renders}">${text}</p>`,
  onHighlighterReady: (callback: (ready: boolean) => void) => { h.callback = callback },
  offHighlighterReady: h.off,
}))

import PartRenderer from './PartRenderer.vue'

describe('PartRenderer highlighter readiness', () => {
  beforeEach(() => {
    h.callback = null
    h.off.mockReset()
    h.renders = 0
  })

  it('re-renders settled markdown when the async highlighter becomes ready', async () => {
    const part: TextUiPart = { id: 'p1', messageID: 'm1', phase: 'settled', kind: 'text', text: '```ts\nconst x = 1\n```' }
    const wrapper = mount(PartRenderer, { props: { part } })

    expect(h.callback).not.toBeNull()
    expect(h.renders).toBe(1)
    h.callback?.(true)
    await nextTick()
    expect(h.renders).toBe(2)

    wrapper.unmount()
    expect(h.off).toHaveBeenCalledTimes(1)
  })
})
