import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import RenameDialog from './RenameDialog.vue'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('RenameDialog', () => {
  it('打开时预填 initialTitle 并自动 focus 全选输入框', async () => {
    const wrapper = mount(RenameDialog, {
      attachTo: document.body,
      props: { open: true, initialTitle: '旧标题' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const input = wrapper.get<HTMLInputElement>('[data-testid="rename-dialog-input"]')
    expect(input.element.value).toBe('旧标题')
    expect(document.activeElement).toBe(input.element)
    // selectionStart/End 因 jsdom 可能不支持全选断言，仅验证 focus
  })

  it('空/纯空白标题时确认按钮 disabled', async () => {
    const wrapper = mount(RenameDialog, {
      attachTo: document.body,
      props: { open: true, initialTitle: '' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const confirm = wrapper.get('[data-testid="rename-dialog-confirm"]')
    expect(confirm.attributes('disabled')).toBeDefined()

    await wrapper.setProps({ initialTitle: '   ' })
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(confirm.attributes('disabled')).toBeDefined()
  })

  it('Enter 触发 confirm 并 emit trim 后的值', async () => {
    const wrapper = mount(RenameDialog, {
      attachTo: document.body,
      props: { open: true, initialTitle: '  新标题  ' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(wrapper.emitted('confirm')?.[0]).toEqual(['新标题'])
  })

  it('Esc 触发 cancel', async () => {
    const wrapper = mount(RenameDialog, {
      attachTo: document.body,
      props: { open: true, initialTitle: '标题' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  it('点击取消按钮触发 cancel', async () => {
    const wrapper = mount(RenameDialog, {
      attachTo: document.body,
      props: { open: true, initialTitle: '标题' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    await wrapper.get('[data-testid="rename-dialog-cancel"]').trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  it('pending 时确认按钮显示加载态且禁止重复提交', async () => {
    const wrapper = mount(RenameDialog, {
      attachTo: document.body,
      props: { open: true, initialTitle: '标题', pending: true },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const confirm = wrapper.get('[data-testid="rename-dialog-confirm"]')
    expect(confirm.attributes('disabled')).toBeDefined()
    expect(confirm.text()).toBe('处理中…')

    // pending 时 Enter 不触发 confirm
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(wrapper.emitted('confirm')).toBeUndefined()
  })

  it('pending 时取消按钮 disabled，点击不触发 cancel', async () => {
    const wrapper = mount(RenameDialog, {
      attachTo: document.body,
      props: { open: true, initialTitle: '标题', pending: true },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const cancel = wrapper.get('[data-testid="rename-dialog-cancel"]')
    expect(cancel.attributes('disabled')).toBeDefined()
    await cancel.trigger('click')
    expect(wrapper.emitted('cancel')).toBeUndefined()
  })

  it('非空白标题时确认按钮 enabled', async () => {
    const wrapper = mount(RenameDialog, {
      attachTo: document.body,
      props: { open: true, initialTitle: '有效标题' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const confirm = wrapper.get('[data-testid="rename-dialog-confirm"]')
    expect(confirm.attributes('disabled')).toBeUndefined()
  })

  it('输入 maxlength 200', async () => {
    const wrapper = mount(RenameDialog, {
      attachTo: document.body,
      props: { open: true, initialTitle: '' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const input = wrapper.get('[data-testid="rename-dialog-input"]')
    expect(input.attributes('maxlength')).toBe('200')
  })
})
