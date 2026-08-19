export type DrawerLayout = 'three' | 'two' | 'one'
export type DrawerSide = 'left' | 'right'

export interface DrawerState {
  leftOpen: boolean
  rightOpen: boolean
}

/**
 * 计算响应式抽屉切换后的状态。
 * one 档两侧互斥；two 档左栏常驻，只允许切换右栏；
 * three 档右栏是可见性开关（圆环承担切换，rightOpen=true 可见）；左侧 grid 常驻列无收起概念。
 */
export function toggleDrawer(layout: DrawerLayout, side: DrawerSide, state: DrawerState): DrawerState {
  if (layout === 'three') {
    return side === 'right' ? { ...state, rightOpen: !state.rightOpen } : state
  }
  if (layout === 'two') {
    return side === 'right' ? { ...state, rightOpen: !state.rightOpen } : state
  }

  if (side === 'left') {
    return state.leftOpen
      ? { leftOpen: false, rightOpen: false }
      : { leftOpen: true, rightOpen: false }
  }
  return state.rightOpen
    ? { leftOpen: false, rightOpen: false }
    : { leftOpen: false, rightOpen: true }
}
