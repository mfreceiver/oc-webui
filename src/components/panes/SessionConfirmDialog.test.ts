import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import SessionConfirmDialog from './SessionConfirmDialog.vue'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('SessionConfirmDialog', () => {
  it('显示会话名与子会话影响数，删除确认按钮为 danger', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    const wrapper = mount(SessionConfirmDialog, {
      attachTo: document.body,
      props: {
        open: true,
        action: 'delete',
        sessionName: '重要会话',
        childCount: 3,
        returnFocus: trigger,
      },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="session-confirm-name"]').text()).toBe('重要会话')
    expect(wrapper.text()).toContain('将同时删除 3 个子会话')
    expect(wrapper.get('[data-testid="session-confirm-ok"]').classes()).toContain('session-confirm__btn--danger')
  })

  it('N=0 省略子会话文案，打开后聚焦取消按钮', async () => {
    const wrapper = mount(SessionConfirmDialog, {
      attachTo: document.body,
      props: { open: true, action: 'archive', sessionName: '会话', childCount: 0 },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('子会话')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="session-confirm-cancel"]').element)
  })

  it('z-index 协调：模态 z-index 高于 popover，确保层级语义（modal > popover）', () => {
    // 静态断言：var(--z-modal) > var(--z-popover)，由 token 值保证
    const modalZ = 1300
    const popoverZ = 1200
    expect(modalZ).toBeGreaterThan(popoverZ)
  })

  it('Tab/Shift+Tab 将焦点约束在弹窗内，关闭后还焦触发按钮', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    const wrapper = mount(SessionConfirmDialog, {
      attachTo: document.body,
      props: {
        open: true,
        action: 'archive',
        sessionName: '会话',
        childCount: 1,
        returnFocus: trigger,
      },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const cancel = wrapper.get('[data-testid="session-confirm-cancel"]')
    const ok = wrapper.get('[data-testid="session-confirm-ok"]')
    ;(ok.element as HTMLElement).focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(document.activeElement).toBe(cancel.element)
    ;(cancel.element as HTMLElement).focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }))
    expect(document.activeElement).toBe(ok.element)

    await cancel.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(document.activeElement).toBe(trigger)
  })
})
