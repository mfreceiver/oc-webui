import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import StreamingText from './StreamingText.vue'

describe('StreamingText', () => {
  it('keeps incomplete output as plain text and renders markdown after liveDone', async () => {
    const wrapper = mount(StreamingText, {
      props: { text: '结论 **成立**', done: false },
    })

    expect(wrapper.get('[data-testid="message-live-body"]').html()).not.toContain('<strong>')
    expect(wrapper.get('[data-testid="message-live-body"]').text()).toBe('结论 **成立**')

    await wrapper.setProps({ done: true })

    expect(wrapper.get('[data-testid="message-live-body"]').html()).toContain('<strong>成立</strong>')
  })
})
