import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import SyncedSpinner from './SyncedSpinner.vue'

const SPIN_PERIOD_MS = 800

/** 断言 style 的 delay 对齐时刻 t 的 800ms 网格：(t − delayMs) mod 800 ≈ 0。 */
function assertGridAligned(t: number, styleAttr: string): void {
  const m = /animation-delay:\s*-(\d+\.\d{3})s/.exec(styleAttr)
  expect(m, `animationDelay 格式非法: ${styleAttr}`).not.toBeNull()
  const delayMs = Math.round(Number.parseFloat(m![1]!) * 1000)
  expect(delayMs).toBeGreaterThanOrEqual(0)
  expect(delayMs).toBeLessThan(SPIN_PERIOD_MS)
  const gridRemainder = (t - delayMs) % SPIN_PERIOD_MS
  const distFromGrid = Math.min(gridRemainder, SPIN_PERIOD_MS - gridRemainder)
  expect(distFromGrid).toBeLessThanOrEqual(0.5)
}

describe('SyncedSpinner（每个 spinner 元素挂载时采样 delay）', () => {
  it('渲染全局 .spinner 基座，delay 对齐挂载时刻网格；透传 attrs（testid/title/aria）', () => {
    vi.setSystemTime(1_700_000_000_000)
    const wrapper = mount(SyncedSpinner, {
      attrs: { 'data-testid': 'sp', title: '忙碌中', 'aria-label': '忙碌中' },
    })
    const span = wrapper.get('span')
    expect(span.classes()).toContain('spinner')
    expect(span.attributes('data-testid')).toBe('sp')
    expect(span.attributes('title')).toBe('忙碌中')
    expect(span.attributes('aria-label')).toBe('忙碌中')
    assertGridAligned(1_700_000_000_000, span.attributes('style') ?? '')
    vi.useRealTimers()
  })

  it('相隔 400ms（半周期）挂载的两个 spinner：各自 delay 对齐各自挂载时刻的网格', () => {
    const t1 = 1_700_000_000_000
    vi.setSystemTime(t1)
    const a = mount(SyncedSpinner)
    const t2 = t1 + 400
    vi.setSystemTime(t2)
    const b = mount(SyncedSpinner)
    assertGridAligned(t1, a.get('span').attributes('style') ?? '')
    assertGridAligned(t2, b.get('span').attributes('style') ?? '')
    vi.useRealTimers()
  })

  it('条件渲染晚于消费组件 setup 挂载 → 采样取元素实际出现时刻（非消费组件 setup 时刻）', async () => {
    // 模拟消费组件：setup 在 t0，spinner 条件 t0+400 才为真 → delay 必须对齐
    // t0+400 的网格（若用消费组件 setup 的陈旧采样，会对齐 t0 网格 → 差半周期）。
    const t0 = 1_700_000_000_000
    const host = mount({
      components: { SyncedSpinner },
      data: () => ({ show: false }),
      template: '<SyncedSpinner v-if="show" data-testid="late" />',
    })
    const t1 = t0 + 400
    vi.setSystemTime(t1)
    await host.setData({ show: true })
    assertGridAligned(t1, host.get('[data-testid="late"]').attributes('style') ?? '')
    vi.useRealTimers()
  })

  it('挂载后重渲染不重算 delay（不 seek 运行中的动画）', async () => {
    const t = 1_700_000_000_000
    vi.setSystemTime(t)
    const wrapper = mount(SyncedSpinner)
    const style = wrapper.get('span').attributes('style')
    vi.setSystemTime(t + 300)
    await wrapper.vm.$forceUpdate()
    await wrapper.vm.$nextTick()
    expect(wrapper.get('span').attributes('style')).toBe(style)
    vi.useRealTimers()
  })
})
