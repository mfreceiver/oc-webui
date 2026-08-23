import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ConfirmDialog from './ConfirmDialog.vue'

function mountConfirm(props: Record<string, unknown> = {}) {
  return mount(ConfirmDialog, {
    props: { open: true, title: '删除会话', body: '该操作不可撤销。', ...props },
    attachTo: document.body,
  })
}

describe('ConfirmDialog', () => {
  it('渲染标题与正文（纯文本插值）', () => {
    const wrapper = mountConfirm()
    expect(wrapper.get('[data-testid="dialog-root-title"]').text()).toBe('删除会话')
    expect(wrapper.get('[data-testid="confirm-dialog-body"]').text()).toBe('该操作不可撤销。')
    wrapper.unmount()
  })

  it('点击确认 → emit confirm 并收敛 update:open false', async () => {
    const wrapper = mountConfirm()
    await wrapper.get('[data-testid="confirm-dialog-confirm"]').trigger('click')
    expect(wrapper.emitted('confirm')).toHaveLength(1)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  it('点击取消 → emit cancel 并收敛 update:open false', async () => {
    const wrapper = mountConfirm()
    await wrapper.get('[data-testid="confirm-dialog-cancel"]').trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  it('Escape/遮罩（DialogRoot update:open false）→ emit cancel', async () => {
    const wrapper = mountConfirm()
    const dialog = wrapper.find('dialog')
    await dialog.trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    expect(wrapper.emitted('confirm')).toBeUndefined()
    wrapper.unmount()
  })

  it('danger 切换确认钮实底为 error 色', async () => {
    const wrapper = mountConfirm({ danger: false })
    const confirmButton = wrapper.get('[data-testid="confirm-dialog-confirm"]')
    expect(confirmButton.classes()).not.toContain('confirm-dialog__button--danger')
    await wrapper.setProps({ danger: true })
    expect(confirmButton.classes()).toContain('confirm-dialog__button--danger')
    wrapper.unmount()
  })

  it('confirmText/cancelText 覆盖默认文案', () => {
    const wrapper = mountConfirm({ confirmText: '删除', cancelText: '再想想' })
    expect(wrapper.get('[data-testid="confirm-dialog-confirm"]').text()).toBe('删除')
    expect(wrapper.get('[data-testid="confirm-dialog-cancel"]').text()).toBe('再想想')
    wrapper.unmount()
  })
})
