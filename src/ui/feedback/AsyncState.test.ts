import { mount, type ComponentMountingOptions } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import AsyncState from './AsyncState.vue'

function mountState(
  props: Record<string, unknown> = {},
  slots: NonNullable<ComponentMountingOptions<typeof AsyncState>['slots']> = {},
) {
  return mount(AsyncState, {
    props: { status: 'ready', ...props },
    slots,
  })
}

describe('AsyncState', () => {
  it('loading → 渲染骨架行（默认 5 行 × 34px）', () => {
    const wrapper = mountState({ status: 'loading' })
    const rows = wrapper.findAll('[data-testid="skeleton-row"]')
    expect(rows).toHaveLength(5)
    expect(rows[0]?.attributes('style')).toContain('height: 34px')
    expect(wrapper.find('[data-testid="async-state-error"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('loading 行数/行高可配', () => {
    const wrapper = mountState({ status: 'loading', skeletonRows: 3, skeletonRowHeight: 20 })
    const rows = wrapper.findAll('[data-testid="skeleton-row"]')
    expect(rows).toHaveLength(3)
    expect(rows[0]?.attributes('style')).toContain('height: 20px')
    wrapper.unmount()
  })

  it('error → role=alert + errorMessage + 重试按钮 emit retry', async () => {
    const wrapper = mountState({ status: 'error', errorMessage: '网络中断' })
    const alertBox = wrapper.get('[data-testid="async-state-error"]')
    expect(alertBox.attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="async-state-message"]').text()).toBe('网络中断')

    await wrapper.get('[data-testid="async-state-retry"]').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
    wrapper.unmount()
  })

  it('error 缺省文案为「加载失败」', () => {
    const wrapper = mountState({ status: 'error' })
    expect(wrapper.get('[data-testid="async-state-message"]').text()).toBe('加载失败')
    wrapper.unmount()
  })

  it('error 槽可覆盖默认错误区', () => {
    const wrapper = mountState(
      { status: 'error' },
      { error: '<p data-testid="custom-error">自定义错误</p>' },
    )
    expect(wrapper.find('[data-testid="async-state-retry"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="custom-error"]').text()).toBe('自定义错误')
    wrapper.unmount()
  })

  it('empty → 默认「暂无内容」；empty 槽可覆盖', () => {
    const wrapper = mountState({ status: 'empty' })
    expect(wrapper.get('[data-testid="async-state-empty"]').text()).toBe('暂无内容')
    wrapper.unmount()

    const custom = mountState({ status: 'empty' }, { empty: () => '空目录' })
    expect(custom.text()).toContain('空目录')
    custom.unmount()
  })

  it('ready → 渲染 default 槽，不含骨架/错误/空态', () => {
    const wrapper = mountState({ status: 'ready' }, { default: () => '数据列表' })
    expect(wrapper.text()).toBe('数据列表')
    expect(wrapper.find('[data-testid="skeleton-rows"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="async-state-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="async-state-empty"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
