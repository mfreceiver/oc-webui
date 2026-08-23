import { mount, type ComponentMountingOptions } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { h, nextTick } from 'vue'
import MenuRoot from './MenuRoot.vue'

type MenuSlots = NonNullable<ComponentMountingOptions<typeof MenuRoot>['slots']>

function activeTestId(): string | null {
  return document.activeElement?.getAttribute('data-testid') ?? null
}

/** 三个 menuitem（c 禁用），onClick 记录激活顺序。 */
function makeSlots(selected: string[]): MenuSlots {
  return {
    trigger: () => h('button', { type: 'button' }, '菜单'),
    default: () => [
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          'data-testid': 'mi-a',
          onClick: () => selected.push('a'),
        },
        'A',
      ),
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          'data-testid': 'mi-b',
          onClick: () => selected.push('b'),
        },
        'B',
      ),
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          'data-testid': 'mi-c',
          disabled: true,
        },
        'C',
      ),
    ],
  }
}

describe('MenuRoot', () => {
  it('容器 role=menu，trigger 槽透传', () => {
    const wrapper = mount(MenuRoot, {
      props: { open: true },
      slots: makeSlots([]),
      attachTo: document.body,
    })
    expect(wrapper.get('[data-testid="menu-root"]').attributes('role')).toBe('menu')
    expect(wrapper.text()).toContain('菜单')
    wrapper.unmount()
  })

  it('打开时自动聚焦第一个可用项', async () => {
    const wrapper = mount(MenuRoot, {
      props: { open: true },
      slots: makeSlots([]),
      attachTo: document.body,
    })
    await nextTick()
    expect(activeTestId()).toBe('mi-a')
    wrapper.unmount()
  })

  it('ArrowDown 前进并在可用项间循环（跳过禁用项）', async () => {
    const wrapper = mount(MenuRoot, {
      props: { open: true },
      slots: makeSlots([]),
      attachTo: document.body,
    })
    await nextTick()
    const menu = wrapper.get('[data-testid="menu-root"]')

    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(activeTestId()).toBe('mi-b')
    // 再次 Down：越过禁用的 mi-c，回绕到 mi-a
    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(activeTestId()).toBe('mi-a')
    wrapper.unmount()
  })

  it('ArrowUp 从首项回绕到末个可用项', async () => {
    const wrapper = mount(MenuRoot, {
      props: { open: true },
      slots: makeSlots([]),
      attachTo: document.body,
    })
    await nextTick()
    const menu = wrapper.get('[data-testid="menu-root"]')
    await menu.trigger('keydown', { key: 'ArrowUp' })
    expect(activeTestId()).toBe('mi-b')
    wrapper.unmount()
  })

  it('Home/End 聚焦首/末可用项', async () => {
    const wrapper = mount(MenuRoot, {
      props: { open: true },
      slots: makeSlots([]),
      attachTo: document.body,
    })
    await nextTick()
    const menu = wrapper.get('[data-testid="menu-root"]')

    await menu.trigger('keydown', { key: 'End' })
    expect(activeTestId()).toBe('mi-b')
    await menu.trigger('keydown', { key: 'Home' })
    expect(activeTestId()).toBe('mi-a')
    wrapper.unmount()
  })

  it('Enter 激活当前聚焦项；Space 同义', async () => {
    const selected: string[] = []
    const wrapper = mount(MenuRoot, {
      props: { open: true },
      slots: makeSlots(selected),
      attachTo: document.body,
    })
    await nextTick()
    const menu = wrapper.get('[data-testid="menu-root"]')

    await menu.trigger('keydown', { key: 'Enter' })
    expect(selected).toEqual(['a'])

    await menu.trigger('keydown', { key: 'ArrowDown' })
    await menu.trigger('keydown', { key: ' ' })
    expect(selected).toEqual(['a', 'b'])
    wrapper.unmount()
  })

  it('v-model:open 透传给 PopoverRoot', async () => {
    const wrapper = mount(MenuRoot, {
      props: { open: false },
      slots: makeSlots([]),
      attachTo: document.body,
    })
    // 关闭态下打开：watch → nextTick 聚焦首项
    await wrapper.setProps({ open: true })
    await nextTick()
    expect(activeTestId()).toBe('mi-a')
    wrapper.unmount()
  })
})
