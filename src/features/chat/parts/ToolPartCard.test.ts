import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ToolPartCard from './ToolPartCard.vue'

describe('ToolPartCard', () => {
  it('reports user expansion so recovery can revalidate its message', async () => {
    const wrapper = mount(ToolPartCard, {
      props: {
        part: { id: 'p1', messageID: 'm1', phase: 'settled', kind: 'tool', toolName: 'read', toolCategory: 'read', state: null },
      },
    })

    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('update:expanded')).toEqual([[true]])
  })
})
