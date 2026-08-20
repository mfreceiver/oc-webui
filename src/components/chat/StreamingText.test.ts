import { mount } from '@vue/test-utils'
import { describe, expect, it, vi, afterEach } from 'vitest'
import StreamingText from './StreamingText.vue'
import { BODY_CLICK_KEY } from './ChatMessageList.vue'

function flushPromises() { return new Promise<void>((r) => setTimeout(r, 0)) }

describe('StreamingText', () => {
  afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })

  it('keeps incomplete output as plain text and renders markdown after liveDone', async () => {
    const wrapper = mount(StreamingText, {
      props: { text: '结论 **成立**', done: false },
    })

    expect(wrapper.get('[data-testid="message-live-body"]').html()).not.toContain('<strong>')
    expect(wrapper.get('[data-testid="message-live-body"]').text()).toBe('结论 **成立**')

    await wrapper.setProps({ done: true })

    expect(wrapper.get('[data-testid="message-live-body"]').html()).toContain('<strong>成立</strong>')
  })

  it('T3-C4/C5: done-state markdown still delegates copy via same host without rebinding', async () => {
    const bodyClick = vi.fn()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const wrapper = mount(StreamingText, {
      props: { text: '```ts\nconst n = 1\n```', done: false },
      global: { provide: { [BODY_CLICK_KEY as unknown as string]: bodyClick } },
    })

    expect(wrapper.find('[data-code-copy]').exists()).toBe(false)

    await wrapper.setProps({ done: true })
    await flushPromises()

    const copyBtn = wrapper.find('[data-code-copy]')
    expect(copyBtn.exists()).toBe(true)

    await copyBtn.trigger('click')
    await flushPromises()

    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('const n = 1'))
    expect(bodyClick).not.toHaveBeenCalled()
    expect(wrapper.find('[data-code-feedback]').text()).toBe('已复制')

    bodyClick.mockClear()
    const mdBody = wrapper.get('[data-testid="message-live-body"]')
    await mdBody.trigger('click')
    expect(bodyClick).toHaveBeenCalled()
  })
})
