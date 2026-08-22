import { describe, expect, it } from 'vitest'
import { toggleDrawer, type DrawerState } from './useDrawerState'

describe('toggleDrawer（B2：one/desktop 合并）', () => {
  it('one 档打开左栏时关闭右栏', () => {
    const state: DrawerState = { leftOpen: false, rightOpen: true }
    expect(toggleDrawer('one', 'left', state)).toEqual({ leftOpen: true, rightOpen: false })
  })

  it('one 档打开右栏时关闭左栏', () => {
    const state: DrawerState = { leftOpen: true, rightOpen: false }
    expect(toggleDrawer('one', 'right', state)).toEqual({ leftOpen: false, rightOpen: true })
  })

  it('one 档关闭时双收', () => {
    expect(toggleDrawer('one', 'right', { leftOpen: false, rightOpen: true })).toEqual({
      leftOpen: false,
      rightOpen: false,
    })
    expect(toggleDrawer('one', 'left', { leftOpen: true, rightOpen: false })).toEqual({
      leftOpen: false,
      rightOpen: false,
    })
  })

  it('desktop 档无抽屉语义：任何 toggle 原样返回（侧栏由 usePaneState 状态机接管）', () => {
    const state: DrawerState = { leftOpen: false, rightOpen: false }
    expect(toggleDrawer('desktop', 'left', state)).toBe(state)
    expect(toggleDrawer('desktop', 'right', state)).toBe(state)
  })
})
