import { mount } from '@vue/test-utils'
import { describe, expect, it, vi, afterEach } from 'vitest'
import AssistantMessageRow from './AssistantMessageRow.vue'
import { BODY_CLICK_KEY } from './ChatMessageList.vue'
import { renderMarkdown } from '../../markdown/renderer'

function flushPromises() { return new Promise<void>((r) => setTimeout(r, 0)) }

function makeRow(html?: string) {
  const text = '```ts\nconst n = 1\n```'
  const h = html ?? renderMarkdown(text)
  return {
    key: 'm1',
    id: 'm1',
    role: 'assistant',
    time: '10:00',
    clock: '10:00',
    agent: null,
    providerID: null,
    model: null,
    tokens: null,
    blocks: [
      {
        kind: 'conversation' as const,
        key: 'text-0',
        text,
        placeholder: false,
        cardKey: 'm1|p0',
        html: h,
      },
    ],
    expandRefs: [],
  }
}

describe('AssistantMessageRow code copy delegation', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('T3-C4: copy click is handled by handleCodeCopyClick and does not reach BODY_CLICK', async () => {
    const bodyClick = vi.fn()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const wrapper = mount(AssistantMessageRow, {
      props: { row: makeRow() as any, sessionId: 's1', directory: '/tmp', tokenStreaming: false },
      global: { provide: { [BODY_CLICK_KEY as unknown as string]: bodyClick } },
    })

    const copyBtn = wrapper.find('[data-code-copy]')
    expect(copyBtn.exists()).toBe(true)

    await copyBtn.trigger('click')
    await flushPromises()

    expect(bodyClick).not.toHaveBeenCalled()
    expect(writeText).toHaveBeenCalled()
    const feedback = wrapper.find('[data-code-feedback]')
    expect(feedback.text()).toBe('已复制')
  })

  it('T3-C4: non-copy click continues to BODY_CLICK', async () => {
    const bodyClick = vi.fn()
    const wrapper = mount(AssistantMessageRow, {
      props: { row: makeRow() as any, sessionId: 's1', directory: '/tmp', tokenStreaming: false },
      global: { provide: { [BODY_CLICK_KEY as unknown as string]: bodyClick } },
    })

    const htmlWithLink = renderMarkdown('[docs](https://example.com)')
    const rowWithLink = {
      ...makeRow(htmlWithLink),
      blocks: [
        {
          kind: 'conversation' as const,
          key: 'text-0',
          text: '[docs](https://example.com)',
          placeholder: false,
          cardKey: 'm1|p0',
          html: htmlWithLink,
        },
      ],
    }
    await wrapper.setProps({ row: rowWithLink as any })
    const md2 = wrapper.get('[data-testid="message-md"]')
    await md2.trigger('click')
    expect(bodyClick).toHaveBeenCalled()
  })
})
