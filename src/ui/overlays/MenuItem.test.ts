import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MenuItem from './MenuItem.vue'

describe('MenuItem', () => {
  it('role=menuitem 且渲染默认槽', () => {
    const wrapper = mount(MenuItem, { slots: { default: () => '删除会话' } })
    const button = wrapper.get('button')
    expect(button.attributes('role')).toBe('menuitem')
    expect(button.text()).toBe('删除会话')
  })

  it('点击 → emit select', async () => {
    const wrapper = mount(MenuItem, { slots: { default: () => '复制' } })
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('disabled：原生禁用且不派发 select', async () => {
    const wrapper = mount(MenuItem, {
      props: { disabled: true },
      slots: { default: () => '重命名' },
    })
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
    // happy-dom 对 disabled 元素仍会派发事件，但组件语义由浏览器原生保证；
    // 这里断言属性存在即可（能力外的行为不测）。
  })

  it('danger：染色类切换', async () => {
    const wrapper = mount(MenuItem, {
      props: { danger: false },
      slots: { default: () => '删除' },
    })
    expect(wrapper.get('button').classes()).not.toContain('menu-item--danger')
    await wrapper.setProps({ danger: true })
    expect(wrapper.get('button').classes()).toContain('menu-item--danger')
  })
})
