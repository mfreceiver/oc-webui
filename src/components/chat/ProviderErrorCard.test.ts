import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProviderErrorCard from './ProviderErrorCard.vue'

describe('ProviderErrorCard retry countdown', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('从无 retryAfter 的错误切换为有 retryAfter 时启动倒计时', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-21T00:00:00Z'))
    const wrapper = mount(ProviderErrorCard, { props: { error: '网络错误' } })
    expect(wrapper.text()).not.toContain('秒后可重试')

    await wrapper.setProps({ error: { code: 'provider_rate_limited', retryAfter: 3 } })
    expect(wrapper.text()).toContain('3 秒后可重试')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(wrapper.text()).toContain('2 秒后可重试')
  })

  it('两次 retryAfter 错误切换时从新错误的起始时间重新计时', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-21T00:00:00Z'))
    const wrapper = mount(ProviderErrorCard, {
      props: { error: { code: 'provider_rate_limited', retryAfter: 5 } },
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(wrapper.text()).toContain('3 秒后可重试')

    await wrapper.setProps({ error: { code: 'provider_rate_limited', retryAfter: 5 } })
    expect(wrapper.text()).toContain('5 秒后可重试')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(wrapper.text()).toContain('4 秒后可重试')
  })
})
