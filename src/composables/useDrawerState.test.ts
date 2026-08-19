import { describe, expect, it } from 'vitest'
import { toggleDrawer, type DrawerState } from './useDrawerState'

describe('toggleDrawer', () => {
  it('one 档打开左栏时关闭右栏', () => {
    const state: DrawerState = { leftOpen: false, rightOpen: true }
    expect(toggleDrawer('one', 'left', state)).toEqual({ leftOpen: true, rightOpen: false })
  })

  it('one 档打开右栏时关闭左栏', () => {
    const state: DrawerState = { leftOpen: true, rightOpen: false }
    expect(toggleDrawer('one', 'right', state)).toEqual({ leftOpen: false, rightOpen: true })
  })

  it('three 档右栏可切换（可见性开关）；左侧常驻列不响应', () => {
    expect(toggleDrawer('three', 'right', { leftOpen: false, rightOpen: true })).toEqual({
      leftOpen: false,
      rightOpen: false,
    })
    expect(toggleDrawer('three', 'right', { leftOpen: false, rightOpen: false })).toEqual({
      leftOpen: false,
      rightOpen: true,
    })
    expect(toggleDrawer('three', 'left', { leftOpen: false, rightOpen: true })).toEqual({
      leftOpen: false,
      rightOpen: true,
    })
  })
})
