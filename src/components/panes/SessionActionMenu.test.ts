import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CompositeStatus } from '../../features/sessions/sessionIndexStore'
import type { SessionSkeletonV4 } from '../../api/contracts'
import SessionActionMenu from './SessionActionMenu.vue'

const mockSession: SessionSkeletonV4 = {
  id: 'sess-1', directory: '/work', parentID: null, projectID: null, title: '测试会话',
  agent: null, model: null, time: { created: 1, updated: 1, archived: null }, summary: null,
  tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null,
  tokens_cache_write: null, revert: null, partial: false, degraded: false,
}

function anchor(): HTMLButtonElement {
  const button = document.createElement('button')
  button.getBoundingClientRect = () => ({
    x: 900,
    y: 700,
    top: 700,
    right: 940,
    bottom: 730,
    left: 900,
    width: 40,
    height: 30,
    toJSON: () => ({}),
  })
  document.body.appendChild(button)
  return button
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 960 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 760 })
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('SessionActionMenu', () => {
  it('Teleport 到 body、定位钳制在视口内，并支持归档/删除动作', async () => {
    const wrapper = mount(SessionActionMenu, {
      attachTo: document.body,
      props: { open: true, anchor: anchor(), session: mockSession },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const menu = document.body.querySelector<HTMLElement>('[data-testid="session-action-menu"]')!
    expect(menu).not.toBeNull()
    expect(Number.parseFloat(menu.style.left)).toBeLessThan(900)

    await wrapper.get('[data-testid="session-action-archive"]').trigger('click')
    expect(wrapper.emitted('action')?.[0]).toEqual(['archive'])
    await wrapper.setProps({ open: true })
    await wrapper.get('[data-testid="session-action-delete"]').trigger('click')
    expect(wrapper.emitted('action')?.[1]).toEqual(['delete'])
  })

  it('Escape、外点、滚动与 resize 均请求关闭', async () => {
    const wrapper = mount(SessionActionMenu, {
      attachTo: document.body,
      props: { open: true, anchor: anchor(), session: mockSession },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(2)
    window.dispatchEvent(new Event('scroll'))
    expect(wrapper.emitted('close')).toHaveLength(3)
    window.dispatchEvent(new Event('resize'))
    expect(wrapper.emitted('close')).toHaveLength(4)
  })

  it('重命名项渲染并 emit rename 事件带正确 payload', async () => {
    const wrapper = mount(SessionActionMenu, {
      attachTo: document.body,
      props: { open: true, anchor: anchor(), session: mockSession },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const renameBtn = wrapper.get('[data-testid="session-action-rename"]')
    expect(renameBtn.text()).toContain('重命名')
    await renameBtn.trigger('click')
    expect(wrapper.emitted('rename')).toHaveLength(1)
    const payload = wrapper.emitted('rename')?.[0]?.[0] as { session: typeof mockSession; returnFocusEl: HTMLElement }
    expect(payload).toMatchObject({ session: mockSession })
    expect(payload.returnFocusEl).toBeInstanceOf(HTMLElement)
  })

  it('disabled 时 rename 和 archive/delete 不触发事件', async () => {
    const wrapper = mount(SessionActionMenu, {
      attachTo: document.body,
      props: { open: true, anchor: anchor(), session: mockSession, disabled: true },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    await wrapper.get('[data-testid="session-action-rename"]').trigger('click')
    expect(wrapper.emitted('rename')).toBeUndefined()
    await wrapper.get('[data-testid="session-action-archive"]').trigger('click')
    expect(wrapper.emitted('action')).toBeUndefined()
  })
})

describe('T8（ux-batch-d #8）强制中止入口（composite 渲染条件）', () => {
  function mountMenu(composite?: CompositeStatus) {
    return mount(SessionActionMenu, {
      attachTo: document.body,
      props: { open: true, anchor: anchor(), session: mockSession, composite },
      global: { stubs: { Teleport: true } },
    })
  }

  it('idle 根 + busy 子树 → 渲染强制中止项；点击 emit force-abort {rootId, directory} 并请求关闭', async () => {
    const wrapper = mountMenu({
      selfBusy: false,
      busyChildCount: 2,
      busyChildTitleSamples: ['甲', '乙'],
      busyChildOverflowCount: 0,
    })
    await flushPromises()
    const btn = wrapper.get('[data-testid="session-action-force-abort"]')
    expect(btn.text()).toContain('强制中止')
    await btn.trigger('click')
    expect(wrapper.emitted('forceAbort')?.[0]).toEqual([{ rootId: 'sess-1', directory: '/work' }])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('selfBusy → 渲染强制中止项', async () => {
    const wrapper = mountMenu({ selfBusy: true, busyChildCount: 0, busyChildTitleSamples: [], busyChildOverflowCount: 0 })
    await flushPromises()
    expect(wrapper.find('[data-testid="session-action-force-abort"]').exists()).toBe(true)
  })

  it('composite 缺席或 idle 无 busy 子 → 不渲染强制中止项', async () => {
    const noComposite = mountMenu(undefined)
    await flushPromises()
    expect(noComposite.find('[data-testid="session-action-force-abort"]').exists()).toBe(false)
    noComposite.unmount()
    const idle = mountMenu({ selfBusy: false, busyChildCount: 0, busyChildTitleSamples: [], busyChildOverflowCount: 0 })
    await flushPromises()
    expect(idle.find('[data-testid="session-action-force-abort"]').exists()).toBe(false)
  })
})
