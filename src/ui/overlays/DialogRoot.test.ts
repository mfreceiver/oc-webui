import { mount, type ComponentMountingOptions } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DialogRoot from './DialogRoot.vue'

function mountDialog(
  props: Record<string, unknown> = {},
  slots: NonNullable<ComponentMountingOptions<typeof DialogRoot>['slots']> = {},
) {
  return mount(DialogRoot, {
    props: { open: false, title: '会话信息', ...props },
    slots,
    attachTo: document.body,
  })
}

describe('DialogRoot', () => {
  it('渲染 default/header/footer 槽位，标题自动 id 并以 aria-labelledby 关联', () => {
    const wrapper = mountDialog(
      {},
      { default: () => '正文内容', footer: () => '底部动作' },
    )
    const labelledBy = wrapper.attributes('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    const title = wrapper.get('h2')
    expect(title.attributes('id')).toBe(labelledBy)
    expect(title.text()).toBe('会话信息')
    expect(wrapper.get('.dialog-root__body').text()).toBe('正文内容')
    expect(wrapper.get('.dialog-root__footer').text()).toBe('底部动作')
    wrapper.unmount()
  })

  it('无标题时不输出 aria-labelledby', () => {
    const wrapper = mount(DialogRoot, {
      props: { open: false },
      slots: { default: () => '内容' },
      attachTo: document.body,
    })
    expect(wrapper.attributes('aria-labelledby')).toBeUndefined()
    expect(wrapper.find('h2').exists()).toBe(false)
    wrapper.unmount()
  })

  it('header 槽优先于 title prop', () => {
    const wrapper = mountDialog({}, { header: () => '槽标题' })
    expect(wrapper.get('h2').text()).toBe('槽标题')
    wrapper.unmount()
  })

  it('v-model:open 开关——open=true 打开（open 属性），false 关闭', async () => {
    const wrapper = mountDialog()
    const dialog = wrapper.element as HTMLDialogElement
    expect(dialog.hasAttribute('open')).toBe(false)
    await wrapper.setProps({ open: true })
    expect(dialog.hasAttribute('open')).toBe(true)
    await wrapper.setProps({ open: false })
    expect(dialog.hasAttribute('open')).toBe(false)
    wrapper.unmount()
  })

  it('初始 open=true 时挂载即打开', () => {
    const wrapper = mountDialog({ open: true })
    expect((wrapper.element as HTMLDialogElement).hasAttribute('open')).toBe(true)
    wrapper.unmount()
  })

  it('Escape（原生 cancel 事件）→ 拦截默认关闭并 emit update:open false', async () => {
    const wrapper = mountDialog({ open: true })
    const dialog = wrapper.element as HTMLDialogElement
    const cancelEvent = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancelEvent)
    expect(cancelEvent.defaultPrevented).toBe(true)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  it('点击遮罩（事件目标为 dialog 本体）→ emit update:open false', async () => {
    const wrapper = mountDialog({ open: true })
    await wrapper.trigger('click')
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  it('点击内容区不关闭', async () => {
    const wrapper = mountDialog({ open: true }, { default: () => '内容' })
    await wrapper.get('.dialog-root__body').trigger('click')
    expect(wrapper.emitted('update:open')).toBeUndefined()
    wrapper.unmount()
  })

  it('关闭后焦点还原 opener', async () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const wrapper = mountDialog({ open: false })
    await wrapper.setProps({ open: true })
    await wrapper.setProps({ open: false })
    expect(document.activeElement).toBe(opener)
    opener.remove()
    wrapper.unmount()
  })
})
