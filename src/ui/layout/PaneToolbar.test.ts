import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
// 源码契约：min-height 绑定 --size-pane-toolbar（几何 token 化）。
import source from './PaneToolbar.vue?raw'
import PaneToolbar from './PaneToolbar.vue'

describe('PaneToolbar', () => {
  it('role=toolbar + aria-label，start/end 槽分列', () => {
    const wrapper = mount(PaneToolbar, {
      props: { label: '文件工具条' },
      slots: {
        start: () => '返回',
        end: () => '显隐切换',
      },
    })
    const toolbar = wrapper.get('[data-testid="pane-toolbar"]')
    expect(toolbar.attributes('role')).toBe('toolbar')
    expect(toolbar.attributes('aria-label')).toBe('文件工具条')
    expect(wrapper.get('[data-testid="pane-toolbar-start"]').text()).toBe('返回')
    expect(wrapper.get('[data-testid="pane-toolbar-end"]').text()).toBe('显隐切换')
    wrapper.unmount()
  })

  it('高度消费 --size-pane-toolbar token', () => {
    expect(source).toContain('min-height: var(--size-pane-toolbar)')
  })
})
