import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { StepUiPart, TextUiPart } from '../../../state/blocks'
import PartRenderer from './PartRenderer.vue'

function part(phase: 'live' | 'settled', text: string, kind: 'text' | 'reasoning' = 'text'): TextUiPart {
  return { id: 'p1', messageID: 'm1', phase, kind, text }
}

describe('PartRenderer markdown parity', () => {
  it('renders live text without markdown HTML', () => {
    const wrapper = mount(PartRenderer, { props: { part: part('live', '**streaming**') } })
    expect(wrapper.text()).toContain('**streaming**')
    expect(wrapper.find('strong').exists()).toBe(false)
  })

  it('renders settled text through the sanitized markdown facade', () => {
    const wrapper = mount(PartRenderer, {
      props: { part: part('settled', '**done**<script>alert(1)</script>') },
    })
    expect(wrapper.find('strong').text()).toBe('done')
    expect(wrapper.find('script').exists()).toBe(false)
  })

  it('renders settled reasoning markdown inside details', () => {
    const wrapper = mount(PartRenderer, { props: { part: part('settled', '`code`', 'reasoning') } })
    expect(wrapper.find('details code').text()).toBe('code')
  })

  it('hides semantic step boundaries instead of rendering unsupported cards', () => {
    const step: StepUiPart = {
      id: 'step-1',
      messageID: 'm1',
      phase: 'settled',
      kind: 'step',
      state: null,
    }

    const wrapper = mount(PartRenderer, { props: { part: step } })

    expect(wrapper.text()).toBe('')
    expect(wrapper.html()).not.toContain('Unsupported part')
  })
})
