import { onScopeDispose, ref, type Ref } from 'vue'

/**
 * 桌面断点（B2 几何批）：>= 768 统一 DESKTOP 求解（流体轨，usePaneSpace）；
 * < 768 单栏双抽屉。原 three(≥1280)/two(≥768) 分档已合并为 'desktop'。
 */
export const DESKTOP_MIN = 768

export type Breakpoint = 'desktop' | 'one'

/**
 * matchMedia 监听视口宽度，返回当前布局断档（Ref<'desktop'|'one'>）。
 * 初始值同步取 matches（避免首帧闪烁）；监听器随 effect scope 一并注销。
 */
export function useBreakpoint(): Ref<Breakpoint> {
  const mq = window.matchMedia(`(min-width: ${DESKTOP_MIN}px)`)

  const breakpoint = ref<Breakpoint>(mq.matches ? 'desktop' : 'one')

  function update(): void {
    breakpoint.value = mq.matches ? 'desktop' : 'one'
  }

  mq.addEventListener('change', update)
  onScopeDispose(() => mq.removeEventListener('change', update))

  return breakpoint
}
