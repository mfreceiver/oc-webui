import { mount } from '@vue/test-utils'
import { describe, expect, it, onTestFinished } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import ToastHost from './ToastHost.vue'
import { useToast } from './useToast'

const { toasts, push, clear } = useToast()

describe('ToastHost', () => {
  it('渲染模块级栈：aria-live=polite + 条目 kind 类', async () => {
    clear()
    onTestFinished(clear)
    push('已关联项目', { kind: 'success', duration: 0 })
    push('导出失败', { kind: 'error', duration: 0 })

    const wrapper = mount(ToastHost, { attachTo: document.body })
    await nextTick()

    expect(wrapper.attributes('aria-live')).toBe('polite')
    expect(wrapper.get('[data-testid="toast-host-item-success"]').text()).toContain('已关联项目')
    expect(wrapper.get('[data-testid="toast-host-item-error"]').text()).toContain('导出失败')
    wrapper.unmount()
  })

  it('手动关闭钮移除对应条目', async () => {
    clear()
    onTestFinished(clear)
    push('可关闭通知', { duration: 0 })

    const wrapper = mount(ToastHost, { attachTo: document.body })
    await nextTick()
    expect(toasts.value).toHaveLength(1)

    await wrapper.get('[data-testid="toast-host-dismiss"]').trigger('click')
    await nextTick()
    expect(toasts.value).toHaveLength(0)
    expect(wrapper.find('[data-testid="toast-host-item-info"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('挂载在会话主区中上方，并为状态提供图标', async () => {
    clear()
    onTestFinished(clear)
    push('会话 ID 已复制', { kind: 'success', duration: 0 })

    const Host = defineComponent({
      components: { ToastHost },
      template: '<main class="chat-session-view__canvas"><ToastHost placement="chat" /></main>',
    })
    const wrapper = mount(Host, { attachTo: document.body })
    await nextTick()

    const toastHost = wrapper.get('.chat-session-view__canvas [data-testid="toast-host"]')
    expect(toastHost.classes()).toContain('toast-host--chat')
    expect(toastHost.find('[data-testid="toast-host-item-success"] .toast-host__icon').exists()).toBe(true)
    wrapper.unmount()
  })
})
