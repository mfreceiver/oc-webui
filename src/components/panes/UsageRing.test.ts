import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UsageRing from './UsageRing.vue'

const usage = {
  total: 32_000,
  input: 20_000,
  output: 8_000,
  reasoning: 2_000,
  cache: { read: 1_500, write: 500 },
}

function mountUsageRing(ratio: number) {
  const total = Math.round(ratio * 100_000)
  return mount(UsageRing, {
    props: { usage: { total }, limit: 100_000 },
  })
}

describe('UsageRing：上下文用量色阶与明细', () => {
  it.each([
    [24_000, 'low'],
    [25_000, 'medium'],
    [50_000, 'high'],
    [75_000, 'critical'],
  ] as const)('按阈值 %i/100000 选择色阶 %s', (total, level) => {
    const wrapper = mount(UsageRing, {
      props: { usage: { total }, limit: 100_000 },
    })
    expect(wrapper.get('[data-testid="usage-ring"]').attributes('data-level')).toBe(level)
  })

  it.each([
    [0.2499, 'low'],
    [0.25, 'medium'],
    [0.4999, 'medium'],
    [0.5, 'high'],
    [0.7499, 'high'],
    [0.75, 'critical'],
  ] as const)('maps %.4f usage to %s', (ratio, expected) => {
    const wrapper = mountUsageRing(ratio)
    expect(wrapper.get('[data-testid="usage-ring"]').attributes('data-level')).toBe(expected)
  })

  it('渲染 SVG 双环、title/aria-label 与存在的 token 明细', () => {
    const wrapper = mount(UsageRing, { props: { usage, limit: 128_000 } })
    expect(wrapper.findAll('[data-testid="usage-ring-circle"]')).toHaveLength(2)
    const ring = wrapper.get('[data-testid="usage-ring"]')
    expect(ring.attributes('title')).toBe('上下文 32.0k / 128.0k (25%)')
    expect(ring.attributes('aria-label')).toBe('上下文用量 25%')
    expect(ring.attributes('data-level')).toBe('medium')
    const progress = wrapper.get('.usage-ring__progress')
    expect(Number(progress.attributes('stroke-dashoffset'))).toBeCloseTo(2 * Math.PI * 42 * 0.75)
    expect(wrapper.find('[data-testid="usage-percent"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="usage-empty"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="usage-total"]').text()).toContain('32.0k / 128.0k')
    expect(wrapper.get('[data-testid="usage-input"]').text()).toContain('20,000')
    expect(wrapper.get('[data-testid="usage-output"]').text()).toContain('8,000')
    expect(wrapper.get('[data-testid="usage-reasoning"]').text()).toContain('2,000')
    expect(wrapper.get('[data-testid="usage-cache-read"]').text()).toContain('1,500')
    expect(wrapper.get('[data-testid="usage-cache-write"]').text()).toContain('500')
  })

  it('无 usage 时 title/aria-label 表示不可用', () => {
    const wrapper = mount(UsageRing, { props: {} })
    const ring = wrapper.get('[data-testid="usage-ring"]')
    expect(ring.attributes('title')).toBe('上下文用量不可用')
    expect(ring.attributes('aria-label')).toBe('上下文用量不可用')
    expect(wrapper.find('[data-testid="usage-percent"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="usage-empty"]').exists()).toBe(false)
  })
})
