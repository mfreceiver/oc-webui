export type DrawerLayout = 'desktop' | 'one'
export type DrawerSide = 'left' | 'right'

export interface DrawerState {
  leftOpen: boolean
  rightOpen: boolean
}

/**
 * 计算响应式抽屉切换后的状态（仅 one 档消费：抽屉互斥开合）。
 * desktop 档侧栏恒轨道/浮窗语义（usePaneSpace），无抽屉——原样返回状态。
 */
export function toggleDrawer(layout: DrawerLayout, side: DrawerSide, state: DrawerState): DrawerState {
  if (layout === 'desktop') {
    return state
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
