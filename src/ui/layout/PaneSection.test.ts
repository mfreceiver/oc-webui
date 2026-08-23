import { mount, type ComponentMountingOptions } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import PaneSection from './PaneSection.vue'

function mountSection(
  props: Record<string, unknown> = {},
  slots: NonNullable<ComponentMountingOptions<typeof PaneSection>['slots']> = {},
) {
  return mount(PaneSection, {
    props: { title: '最近会话', ...props },
    slots,
  })
}

describe('PaneSection', () => {
  it('渲染标题与 44px header 结构', () => {
    const wrapper = mountSection()
    expect(wrapper.get('[data-testid="pane-section-title"]').text()).toBe('最近会话')
    expect(wrapper.find('.pane-section__header').exists()).toBe(true)
    wrapper.unmount()
  })

  it('折叠钮切换 v-model:collapsed 并同步 aria-expanded', async () => {
    const wrapper = mountSection()
    const collapse = wrapper.get('[data-testid="pane-section-collapse"]')
    expect(collapse.attributes('aria-expanded')).toBe('true')

    await collapse.trigger('click')
    expect(wrapper.emitted('update:collapsed')).toEqual([[true]])
    await wrapper.setProps({ collapsed: true })
    expect(collapse.attributes('aria-expanded')).toBe('false')
    expect(collapse.attributes('aria-label')).toBe('展开区段')

    await collapse.trigger('click')
    expect(wrapper.emitted('update:collapsed')).toEqual([[true], [false]])
    wrapper.unmount()
  })

  it('折叠隐藏 body（display:none）与 notice/footer；展开恢复', async () => {
    const wrapper = mountSection(
      {},
      {
        notice: () => '数据可能滞后',
        default: () => '列表内容',
        footer: () => '底部动作',
      },
    )
    const body = wrapper.get('[data-testid="pane-section-body"]')
    expect(body.attributes('style')).toBeUndefined()

    await wrapper.setProps({ collapsed: true })
    expect(body.attributes('style')).toContain('display: none')
    // notice/footer 随 body 一并隐藏（v-show 作用于共同容器）
    expect(wrapper.get('[data-testid="pane-section-notice"]').text()).toBe('数据可能滞后')

    await wrapper.setProps({ collapsed: false })
    expect(body.attributes('style')).toBeUndefined()
    expect(wrapper.get('[data-testid="pane-section-footer"]').text()).toBe('底部动作')
    wrapper.unmount()
  })

  it('loading 委托 AsyncState → 骨架行', () => {
    const wrapper = mountSection({ loading: true })
    expect(wrapper.findAll('[data-testid="skeleton-row"]').length).toBeGreaterThan(0)
    expect(wrapper.find('[data-testid="async-state-error"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('error 态透传 errorMessage 与 retry 事件', async () => {
    const wrapper = mountSection({ error: '加载失败' })
    expect(wrapper.get('[data-testid="async-state-message"]').text()).toBe('加载失败')
    await wrapper.get('[data-testid="async-state-retry"]').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
    wrapper.unmount()
  })

  it('empty 态渲染默认空文案；empty 槽可覆盖', () => {
    const wrapper = mountSection({ empty: true })
    expect(wrapper.get('[data-testid="async-state-empty"]').text()).toBe('暂无内容')
    wrapper.unmount()

    const custom = mountSection({ empty: true }, { empty: () => '暂无会话' })
    expect(custom.text()).toContain('暂无会话')
    custom.unmount()
  })

  it('ready 渲染 default 槽与 actions 槽', () => {
    const wrapper = mountSection({}, { default: () => '会话列表', actions: () => '动作' })
    expect(wrapper.get('[data-testid="pane-section-body"]').text()).toContain('会话列表')
    expect(wrapper.get('.pane-section__actions').text()).toBe('动作')
    wrapper.unmount()
  })
})
