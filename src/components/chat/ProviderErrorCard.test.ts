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

describe('ProviderErrorCard 共享横幅类（R6.1：banner-error / btn-mini）', () => {
  it('根节点挂 banner-error；details-toggle 与重发按钮挂 btn-mini', () => {
    const wrapper = mount(ProviderErrorCard, {
      props: { error: { code: 'provider_rate_limited', provider: 'anthropic' }, resend: true },
    })
    expect(wrapper.get('[data-testid="provider-error-banner"]').classes()).toContain('banner-error')
    expect(wrapper.get('[data-testid="provider-error-details-toggle"]').classes()).toContain('btn-mini')
    expect(wrapper.get('[data-testid="status-resend"]').classes()).toContain('btn-mini')
  })
})

describe('ProviderErrorCard 结构化详情字段名（R5.2：locale 统一）', () => {
  it('展开详情后字段名为「提供商/模型」，值原样展示，不出现独立英文字段名 Provider', async () => {
    const wrapper = mount(ProviderErrorCard, {
      props: { error: { code: 'provider_rate_limited', provider: 'anthropic', model: 'claude' } },
    })
    await wrapper.get('[data-testid="provider-error-details-toggle"]').trigger('click')
    const details = wrapper.get('[data-testid="provider-error-details"]')
    expect(details.text()).toContain('提供商')
    expect(details.text()).toContain('模型')
    expect(details.text()).toContain('anthropic')
    expect(details.text()).toContain('claude')
    // 字段名锁定：dt 序列恰为 提供商、模型（provider 值 'anthropic' 是 dd 文本，不参与 dt）
    expect(details.findAll('dt').map((node) => node.text())).toEqual(['提供商', '模型'])
  })
})
