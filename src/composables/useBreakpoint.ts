import { onScopeDispose, ref, type Ref } from 'vue'

/** 三栏断点（redesign §1.3）：>= 1280 三栏 / >= 768 两栏（右栏抽屉）/ < 768 单栏双抽屉。 */
export const THREE_COL_MIN = 1280
export const TWO_COL_MIN = 768

export type Breakpoint = 'three' | 'two' | 'one'

/**
 * matchMedia 监听视口宽度，返回当前布局断档（Ref<'three'|'two'|'one'>）。
 * 初始值同步取 matches（避免首帧闪烁）；监听器随 effect scope 一并注销。
 */
export function useBreakpoint(): Ref<Breakpoint> {
  const threeMq = window.matchMedia(`(min-width: ${THREE_COL_MIN}px)`)
  const twoMq = window.matchMedia(`(min-width: ${TWO_COL_MIN}px)`)

  function current(): Breakpoint {
    if (threeMq.matches) return 'three'
    if (twoMq.matches) return 'two'
    return 'one'
  }

  const breakpoint = ref<Breakpoint>(current())

  function update(): void {
    breakpoint.value = current()
  }

  threeMq.addEventListener('change', update)
  twoMq.addEventListener('change', update)
  onScopeDispose(() => {
    threeMq.removeEventListener('change', update)
    twoMq.removeEventListener('change', update)
  })

  return breakpoint
}
