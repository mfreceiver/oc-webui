import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
// 视觉常量（z-index/--r-xl/--scrim）的静态契约在 tests/visual-contract.test.ts 锁定
import { mount } from '@vue/test-utils'

import DialogShell from './DialogShell.vue'

function mountShell(props: Partial<InstanceType<typeof DialogShell>['$props']> = {}) {
  return mount(DialogShell, {
    props: { open: true, ...props },
    slots: {
      default: '<h2 id="t1">标题</h2><button type="button" class="a">取消</button><button type="button" class="b" disabled>禁用</button><button type="button" class="c">确认</button>',
    },
    attachTo: document.body,
  })
}

describe('DialogShell（F-027 四模态共享壳）', () => {
  it('渲染至 body：遮罩 data-testid 透传、面板 role/aria-modal/aria-labelledby', async () => {
    const wrapper = mountShell({ testid: 'shell-overlay', labelledBy: 't1' })
    await nextTick()
    const overlay = document.body.querySelector('[data-testid="shell-overlay"]') as HTMLElement
    expect(overlay).not.toBeNull()
    const panel = overlay.querySelector('.dialog-shell__panel') as HTMLElement
    expect(panel.getAttribute('role')).toBe('dialog')
    expect(panel.getAttribute('aria-modal')).toBe('true')
    expect(panel.getAttribute('aria-labelledby')).toBe('t1')
    wrapper.unmount()
  })

  it('role 覆盖：alertdialog 透传到面板', async () => {
    const wrapper = mountShell({ role: 'alertdialog' })
    await nextTick()
    expect(document.body.querySelector('.dialog-shell__panel')!.getAttribute('role')).toBe('alertdialog')
    wrapper.unmount()
  })

  it('mousedown 遮罩空白触发 request-close；面板内部按下不触发', async () => {
    const wrapper = mountShell({ testid: 'shell-overlay' })
    await nextTick()
    const overlay = document.body.querySelector('[data-testid="shell-overlay"]') as HTMLElement
    const panel = overlay.querySelector('.dialog-shell__panel') as HTMLElement
    await panel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(wrapper.emitted('request-close')).toBeUndefined()
    await overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(wrapper.emitted('request-close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('Tab 圈闭：主动步进式（前向/后向含回绕），disabled 控件不入焦点序', async () => {
    const wrapper = mountShell()
    await nextTick()
    const panel = document.body.querySelector('.dialog-shell__panel') as HTMLElement
    const first = panel.querySelector('.a') as HTMLButtonElement
    const last = panel.querySelector('.c') as HTMLButtonElement
    // 末位前向 → 回绕到首位（preventDefault + 显式移焦）
    last.focus()
    const tab = new KeyboardEvent('keydown', { key: 'Tab' })
    const spy = vi.spyOn(tab, 'preventDefault')
    window.dispatchEvent(tab)
    expect(spy).toHaveBeenCalled()
    expect(document.activeElement).toBe(first)
    // 首位后向 → 回绕到末位
    first.focus()
    const shift = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true })
    const spy2 = vi.spyOn(shift, 'preventDefault')
    window.dispatchEvent(shift)
    expect(spy2).toHaveBeenCalled()
    expect(document.activeElement).toBe(last)
    // 中间前向（焦点在面板但不在控件上）：接管并落到首个控件
    panel.focus()
    const tab2 = new KeyboardEvent('keydown', { key: 'Tab' })
    const spy3 = vi.spyOn(tab2, 'preventDefault')
    window.dispatchEvent(tab2)
    expect(spy3).toHaveBeenCalled()
    expect(document.activeElement).toBe(first)
    wrapper.unmount()
  })

  it('open=false 不渲染且 Tab 监听已摘除', async () => {
    const wrapper = mountShell()
    await wrapper.setProps({ open: false })
    expect(document.body.querySelector('.dialog-shell__panel')).toBeNull()
    const tab = new KeyboardEvent('keydown', { key: 'Tab' })
    const spy = vi.spyOn(tab, 'preventDefault')
    window.dispatchEvent(tab)
    expect(spy).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
