import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
// 源码契约：尺寸消费 --size-icon-button token。
import source from './IconButton.vue?raw'
import IconButton from './IconButton.vue'

function mountButton(props: Record<string, unknown> = {}) {
  return mount(IconButton, {
    props: { ariaLabel: '关闭', ...props },
    slots: { icon: () => '✕' },
  })
}

describe('IconButton', () => {
  it('aria-label 必填透传；icon 槽渲染', () => {
    const wrapper = mountButton({ ariaLabel: '返回上一目录' })
    const button = wrapper.get('button')
    expect(button.attributes('aria-label')).toBe('返回上一目录')
    expect(button.text()).toBe('✕')
    expect(button.find('.spinner').exists()).toBe(false)
    wrapper.unmount()
  })

  it('loading → spinner 替换图标 + disabled + aria-busy', () => {
    const wrapper = mountButton({ loading: true })
    const button = wrapper.get('button')
    expect(button.find('.spinner').exists()).toBe(true)
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('aria-busy')).toBe('true')
    expect(button.text()).toBe('')
    wrapper.unmount()
  })

  it('disabled 原生禁用', () => {
    const wrapper = mountButton({ disabled: true })
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('可用时点击 → emit click（携带事件）', async () => {
    const wrapper = mountButton()
    await wrapper.get('button').trigger('click')
    const emitted = wrapper.emitted('click')
    expect(emitted).toHaveLength(1)
    expect(emitted?.[0]?.[0]).toBeInstanceOf(MouseEvent)
    wrapper.unmount()
  })

  it('尺寸消费 --size-icon-button token', () => {
    expect(source).toContain('width: var(--size-icon-button)')
    expect(source).toContain('height: var(--size-icon-button)')
  })
})
