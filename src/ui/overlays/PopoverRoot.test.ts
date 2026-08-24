import { h } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
// 源码契约：happy-dom 无 CSS anchor positioning 渲染能力，
// anchor-name/position-anchor/position-try 布局效果不可测——以 ?raw 源码断言代替（下注）。
import source from './PopoverRoot.vue?raw'
import PopoverRoot from './PopoverRoot.vue'

function mountPopover(props: Record<string, unknown> = {}) {
  return mount(PopoverRoot, {
    props: { open: false, ...props },
    slots: {
      trigger: () => '触发器',
      default: () => '面板内容',
    },
    attachTo: document.body,
  })
}

describe('PopoverRoot', () => {
  it('面板为 popover=manual，trigger/内容槽渲染', () => {
    const wrapper = mountPopover()
    const panel = wrapper.get('[data-testid="popover-root-panel"]')
    expect(panel.attributes('popover')).toBe('manual')
    expect(wrapper.get('.popover-root__anchor').text()).toBe('触发器')
    expect(panel.text()).toBe('面板内容')
    wrapper.unmount()
  })

  it('placement 映射 position-area 类', async () => {
    const wrapper = mountPopover({ placement: 'top-end' })
    expect(wrapper.get('[data-testid="popover-root-panel"]').classes()).toContain(
      'popover-root__panel--top-end',
    )
    await wrapper.setProps({ placement: 'left-start' })
    expect(wrapper.get('[data-testid="popover-root-panel"]').classes()).toContain(
      'popover-root__panel--left-start',
    )
    wrapper.unmount()
  })

  it('v-model:open 开闭不抛错（showPopover/hidePopover 可选调用容差）', async () => {
    const wrapper = mountPopover()
    await wrapper.setProps({ open: true })
    expect(wrapper.emitted('update:open')).toBeUndefined()
    await wrapper.setProps({ open: false })
    expect(wrapper.emitted('update:open')).toBeUndefined()
    wrapper.unmount()
  })

  it('Escape（document keydown）→ emit update:open false 且 preventDefault', async () => {
    const wrapper = mountPopover({ open: true })
    const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    document.dispatchEvent(escapeEvent)
    expect(escapeEvent.defaultPrevented).toBe(true)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  it('面板外 pointerdown → 关闭；面板内与 trigger 命中豁免', async () => {
    const wrapper = mountPopover({ open: true })

    // 面板内：不关闭
    await wrapper.get('[data-testid="popover-root-panel"]').trigger('pointerdown')
    expect(wrapper.emitted('update:open')).toBeUndefined()

    // trigger 锚内：不关闭（开合交由消费方 toggle）
    await wrapper.get('.popover-root__anchor').trigger('pointerdown')
    expect(wrapper.emitted('update:open')).toBeUndefined()

    // 面板外（document）：关闭
    document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  it('tab 交互的 composedPath 命中面板时保持打开', async () => {
    const wrapper = mount(PopoverRoot, {
      props: { open: true },
      slots: {
        trigger: () => '触发器',
        default: () => h('button', { type: 'button', role: 'tab', 'data-testid': 'context-popover-tab' }, '文件'),
      },
      attachTo: document.body,
    })
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element
    const tab = wrapper.get('[data-testid="context-popover-tab"]').element
    const event = new Event('pointerdown', { bubbles: true })
    Object.defineProperty(event, 'composedPath', { value: () => [tab, panel, document, window] })
    document.dispatchEvent(event)

    expect(wrapper.emitted('update:open')).toBeUndefined()
    wrapper.unmount()
  })

  it('关闭后焦点还原 opener', async () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const wrapper = mountPopover({ open: false })
    await wrapper.setProps({ open: true })
    await wrapper.setProps({ open: false })
    expect(document.activeElement).toBe(opener)
    opener.remove()
    wrapper.unmount()
  })

  // —— 源码契约（happy-dom 能力外，见文件头注释）——
  it('源码包含 CSS anchor positioning 关键声明', () => {
    expect(source).toContain('anchor-name')
    expect(source).toContain('position-anchor')
    expect(source).toContain('position-try-fallbacks')
    expect(source).toContain('position-area')
    expect(source).toMatch(/popover="manual"/)
  })
})
