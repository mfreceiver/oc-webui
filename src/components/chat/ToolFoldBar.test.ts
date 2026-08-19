/**
 * ToolFoldBar（折叠条）+ ToolCardShell（卡片外壳）组件测试（M4B §3）。
 * 两者均为纯展示/受控组件：状态由父级持有，点击仅 emit。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ToolCardShell from './ToolCardShell.vue'
import ToolFoldBar from './ToolFoldBar.vue'

describe('ToolFoldBar', () => {
  it('渲染类别 icon+计数（仅非零类别），无文字标题', () => {
    const wrapper = mount(ToolFoldBar, {
      props: { counts: { READS: 2, SHELL: 1, EDITS: 0 }, expanded: false },
    })
    expect(wrapper.find('[data-testid="tool-fold-cat-READS"] .tool-fold-bar__icon svg').exists()).toBe(true)
    expect(wrapper.find('[data-testid="tool-fold-cat-READS"] .tool-fold-bar__count').text()).toBe('2')
    expect(wrapper.find('[data-testid="tool-fold-cat-SHELL"] .tool-fold-bar__icon svg').exists()).toBe(true)
    expect(wrapper.find('[data-testid="tool-fold-cat-SHELL"] .tool-fold-bar__count').text()).toBe('1')
    expect(wrapper.find('[data-testid="tool-fold-cat-EDITS"]').exists()).toBe(false)
    // 无类别文字（ocdroid §1：icon+计数即可）
    expect(wrapper.text()).not.toContain('读取')
  })

  it('受控：点击 emit toggle，不内部翻转展开态；expanded 由父级驱动', async () => {
    const wrapper = mount(ToolFoldBar, { props: { counts: { READS: 2 }, expanded: false } })
    expect(wrapper.attributes('aria-expanded')).toBe('false')
    await wrapper.trigger('click')
    expect(wrapper.emitted('toggle')).toHaveLength(1)
    // 未更新 expanded prop → 仍收起（受控语义）
    expect(wrapper.attributes('aria-expanded')).toBe('false')
    await wrapper.setProps({ expanded: true })
    expect(wrapper.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('.tool-fold-bar--expanded').exists()).toBe(true)
  })

  it('disabled：按钮禁用且不 emit toggle', async () => {
    const wrapper = mount(ToolFoldBar, {
      props: { counts: { READS: 2 }, expanded: false, disabled: true },
    })
    expect(wrapper.attributes('disabled')).toBeDefined()
    await wrapper.trigger('click')
    expect(wrapper.emitted('toggle')).toBeUndefined()
  })

  it('空计数：仅 chevron 仍可渲染', () => {
    const wrapper = mount(ToolFoldBar, { props: { counts: {}, expanded: false } })
    expect(wrapper.find('[data-testid="tool-fold-bar"]').exists()).toBe(true)
    expect(wrapper.findAll('.tool-fold-bar__cat').length).toBe(0)
    expect(wrapper.find('svg.tool-fold-bar__chevron').exists()).toBe(true)
  })
})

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
    const failed = mount(ToolCardShell, { props: { icon: '❯', title: 'x', status: 'error' } })
    expect(failed.find('[data-testid="tool-card-status"]').text()).toBe('失败')
    expect(failed.find('.tool-card__status--error').exists()).toBe(true)
  })

  it('未知 status 显示原值；无 status/subtitle 不渲染对应节点；缺省无 chevron', () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x', status: 'weird' },
    })
    expect(wrapper.find('[data-testid="tool-card-status"]').text()).toBe('weird')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(false)
  })

  it('chevron=true 时显示且随 expanded 切换旋转 class', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x', chevron: true, expanded: false },
    })
    expect(wrapper.find('svg.tool-card__chevron').exists()).toBe(true)
    expect(wrapper.find('.tool-card--expanded').exists()).toBe(false)
    await wrapper.setProps({ expanded: true })
    expect(wrapper.find('svg.tool-card__chevron').exists()).toBe(true)
    expect(wrapper.find('.tool-card--expanded').exists()).toBe(true)
  })
})
