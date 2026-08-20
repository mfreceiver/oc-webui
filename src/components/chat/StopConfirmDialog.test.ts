/**
 * StopConfirmDialog TDD — 缺陷1 定向验证
 * 要求：watch immediate:true，初始 open:true 即初始化；统一安全还焦；避免重复监听/还焦
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import StopConfirmDialog from './StopConfirmDialog.vue'

function mountDialog(props: { open: boolean; aborting?: boolean } = { open: true }) {
  return mount(StopConfirmDialog, {
    props,
    attachTo: document.body,
  })
}

describe('StopConfirmDialog 缺陷1', () => {
  let triggerBtn: HTMLButtonElement

  beforeEach(() => {
    triggerBtn = document.createElement('button')
    triggerBtn.textContent = 'trigger'
    triggerBtn.setAttribute('data-testid', 'trigger')
    document.body.appendChild(triggerBtn)
    triggerBtn.focus()
    expect(document.activeElement).toBe(triggerBtn)
  })

  afterEach(() => {
    triggerBtn.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('初始 open:true 挂载时 nextTick 后取消钮获得焦点', async () => {
    const wrapper = mountDialog({ open: true })
    await nextTick()
    await nextTick()
    const cancel = document.body.querySelector('[data-testid="stop-confirm-cancel"]') as HTMLButtonElement | null
    expect(cancel).not.toBeNull()
    // focusFirstSafe should have focused cancel
    expect(document.activeElement).toBe(cancel)
    wrapper.unmount()
  })

  it('初始 open:true 已注册键盘监听：Escape emit cancel', async () => {
    const wrapper = mountDialog({ open: true })
    await nextTick()
    const e = new KeyboardEvent('keydown', { key: 'Escape' })
    window.dispatchEvent(e)
    expect(wrapper.emitted('cancel')).toBeTruthy()
    expect(wrapper.emitted('cancel')!.length).toBe(1)
    wrapper.unmount()
  })

  it('Tab/Shift+Tab 动态圈闭：2控件时循环；aborting时仅一个控件且 preventDefault', async () => {
    // 2 controls
    const wrapper = mountDialog({ open: true, aborting: false })
    await nextTick()
    const cancel = document.body.querySelector('[data-testid="stop-confirm-cancel"]') as HTMLButtonElement
    const confirm = document.body.querySelector('[data-testid="stop-confirm-ok"]') as HTMLButtonElement
    expect(cancel).toBeTruthy()
    expect(confirm).toBeTruthy()
    // focus cancel then Tab => should go to confirm (simulate by setting activeElement)
    cancel.focus()
    expect(document.activeElement).toBe(cancel)
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab' })
    const preventSpy = vi.spyOn(tabEvent, 'preventDefault')
    window.dispatchEvent(tabEvent)
    expect(preventSpy).toHaveBeenCalled()
    // After trapTab, focus should be confirm (or cancel->confirm logic)
    // In our impl, if activeElement !== last, focus first? Let's check logic: if activeElement===last then first else last? Wait trapTab:
    // if shift => if active===first then last else first
    // else => if active===last then first else last (so else branch: active===last ? first : last? Actually code: if active===last first else last)
    // So from first Tab -> last (confirm)
    expect(document.activeElement).toBe(confirm)

    // Shift+Tab from first should go last
    cancel.focus()
    const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true })
    const preventSpy2 = vi.spyOn(shiftTab, 'preventDefault')
    window.dispatchEvent(shiftTab)
    expect(preventSpy2).toHaveBeenCalled()
    expect(document.activeElement).toBe(confirm)

    wrapper.unmount()

    // aborting true -> only cancel focusable
    const wrapper2 = mountDialog({ open: true, aborting: true })
    await nextTick()
    const cancel2 = document.body.querySelector('[data-testid="stop-confirm-cancel"]') as HTMLButtonElement
    cancel2.focus()
    const tabEvent2 = new KeyboardEvent('keydown', { key: 'Tab' })
    const preventSpy3 = vi.spyOn(tabEvent2, 'preventDefault')
    window.dispatchEvent(tabEvent2)
    expect(preventSpy3).toHaveBeenCalled()
    // aborting 时仅一个可用控件，事件被 preventDefault，不要依赖 happy-dom 移动焦点断言移动，但保证 preventDefault 被调用且不会抛错
    expect(document.activeElement).toBe(cancel2)
    wrapper2.unmount()
  })

  it('打开状态卸载还焦到触发元素', async () => {
    const wrapper = mountDialog({ open: true })
    await nextTick()
    // cancel focused, trigger still in DOM
    wrapper.unmount()
    await nextTick()
    expect(document.activeElement).toBe(triggerBtn)
  })

  it('触发元素已卸载时安全跳过还焦不抛错', async () => {
    const wrapper = mountDialog({ open: true })
    await nextTick()
    triggerBtn.remove()
    expect(() => wrapper.unmount()).not.toThrow()
    // after unmount, activeElement should not be detached trigger
    expect(document.activeElement).not.toBe(triggerBtn)
  })

  it('关闭时还焦且避免重复还焦/重复监听', async () => {
    const wrapper = mountDialog({ open: true })
    await nextTick()
    // close via prop
    await wrapper.setProps({ open: false })
    await nextTick()
    expect(document.activeElement).toBe(triggerBtn)
    // second close shouldn't double-restore or throw
    await wrapper.setProps({ open: false })
    await nextTick()
    expect(document.activeElement).toBe(triggerBtn)
    // Escape after close should not emit
    const e = new KeyboardEvent('keydown', { key: 'Escape' })
    window.dispatchEvent(e)
    // only initial close's focus, no extra cancel emit after close
    const cancelCount = wrapper.emitted('cancel')?.length ?? 0
    // we didn't trigger cancel via prop change, only Escape after close should not emit
    expect(cancelCount).toBe(0)
    wrapper.unmount()
  })
})
