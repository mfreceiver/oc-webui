/**
 * ToolCardShell 组件测试（Lane F1）：
 *  - 统一卡片基座：icon/title/subtitle/状态徽标/chevron/slot
 *  - 四态徽标（success/error/running/pending）
 *  - interactive 形态（button 根节点 + emit select）
 *  - shared width and title truncation/expansion contract
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ToolCardShell from './ToolCardShell.vue'

describe('ToolCardShell', () => {
  it('渲染 icon/title/subtitle/状态映射 + 默认 slot 正文', () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '❯', title: 'pnpm test', subtitle: 'bash · +1 −2', status: 'success' },
      slots: { default: '<p data-testid="slot-body">正文</p>' },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('pnpm test')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('bash · +1 −2')
    expect(wrapper.find('[data-testid="tool-card-status"]').text()).toBe('完成')
    expect(wrapper.find('[data-testid="slot-body"]').exists()).toBe(true)
  })

  it('running/error 状态映射（运行中/失败）', () => {
    const running = mount(ToolCardShell, { props: { icon: '❯', title: 'x', status: 'running' } })
    expect(running.find('[data-testid="tool-card-status"]').text()).toBe('运行中')
    expect(running.find('.spinner').exists()).toBe(true)
    const failed = mount(ToolCardShell, { props: { icon: '❯', title: 'x', status: 'error' } })
    expect(failed.find('[data-testid="tool-card-status"]').text()).toBe('✗ 失败')
    expect(failed.find('.tool-card__status--error').exists()).toBe(true)
    expect(failed.find('.tool-card__status-x').exists()).toBe(true)
  })

  it('pending 态显示空心灰点 + 「待运行」', () => {
    const wrapper = mount(ToolCardShell, { props: { icon: '⚙', title: 'x', status: 'pending' } })
    expect(wrapper.find('[data-testid="tool-card-status"]').text()).toBe('待运行')
    expect(wrapper.find('.tool-card__status--pending').exists()).toBe(true)
    expect(wrapper.find('.tool-card__status-dot').exists()).toBe(true)
  })

  it('无 status/subtitle 不渲染对应节点；缺省无 chevron', () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x' },
    })
    expect(wrapper.find('[data-testid="tool-card-status"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(false)
  })

  it('chevron=true 时显示且随 expanded 切换旋转；icon 槽尺寸稳定', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x', chevron: true, expanded: false },
    })
    expect(wrapper.find('svg.tool-card__chevron').exists()).toBe(true)
    expect(wrapper.find('.tool-card--expanded').exists()).toBe(false)
    await wrapper.setProps({ expanded: true })
    expect(wrapper.find('svg.tool-card__chevron').exists()).toBe(true)
    expect(wrapper.find('.tool-card--expanded').exists()).toBe(true)
    expect(wrapper.get('[data-testid="tool-card-title"]').classes()).toContain('tool-card__title')
    expect(wrapper.get('.tool-card__icon').classes()).toContain('tool-card__icon--fixed')
  })

  it('interactive=false（缺省）：根节点为 div，无 select emit', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x' },
    })
    expect(wrapper.element.tagName).toBe('DIV')
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('interactive=true：根节点为 button，点击 emit select', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x', interactive: true },
    })
    expect(wrapper.element.tagName).toBe('BUTTON')
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('interactive + disabled：button 禁用，点击不 emit select', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x', interactive: true, disabled: true },
    })
    expect(wrapper.attributes('disabled')).toBeDefined()
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('提供统一卡片宽度与可截断标题的稳定 class hooks', () => {
    const wrapper = mount(ToolCardShell, { props: { icon: '⚙', title: 'x' } })
    expect(wrapper.classes()).toContain('tool-card')
  })
})
