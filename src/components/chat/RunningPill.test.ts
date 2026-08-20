import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import RunningPill from './RunningPill.vue'

describe('RunningPill', () => {
  it('renders default label "运行中" and role status', () => {
    const wrapper = mount(RunningPill)
    expect(wrapper.get('[data-testid="running-pill"]').attributes('role')).toBe('status')
    expect(wrapper.get('.running-pill__label').text()).toBe('运行中')
    expect(wrapper.find('.running-pill__dot').exists()).toBe(true)
  })

  it('renders custom label', () => {
    const wrapper = mount(RunningPill, { props: { label: '处理中' } })
    expect(wrapper.get('.running-pill__label').text()).toBe('处理中')
  })

  it('renders elapsed mm:ss label', () => {
    const wrapper = mount(RunningPill, { props: { active: true } })
    expect(wrapper.get('[data-testid="running-pill-elapsed"]').text()).toMatch(/^\d{2}:\d{2}$/)
  })

  it('active false does not increment but still renders', async () => {
    vi.useFakeTimers()
    const wrapper = mount(RunningPill, { props: { active: false } })
    expect(wrapper.get('[data-testid="running-pill-elapsed"]').text()).toBe('00:00')
    vi.useRealTimers()
    wrapper.unmount()
  })
})
