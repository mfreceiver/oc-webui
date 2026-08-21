// useBreakpoint 单测（redesign §1.3）：matchMedia 断档 three/two/one。
// happy-dom 的 matchMedia matches 不可随宽度手动变化，这里用可控的假
// MediaQueryList spyOn(window, 'matchMedia')，手动翻转 matches 并派发
// change 事件，验证初始断档、响应式更新与 effect scope 注销。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope, type Ref } from 'vue'
import { THREE_COL_MIN, TWO_COL_MIN, useBreakpoint, type Breakpoint } from './useBreakpoint'

/** 可控假 MediaQueryList：matches 可翻转，change 监听器可查询/派发。 */
class FakeMQL {
  matches = false
  private readonly listeners = new Set<(e: Event) => void>()
  readonly media: string
  constructor(media: string) {
    this.media = media
  }
  addEventListener(_type: 'change', fn: (e: Event) => void): void {
    this.listeners.add(fn)
  }
  removeEventListener(_type: 'change', fn: (e: Event) => void): void {
    this.listeners.delete(fn)
  }
  /** 模拟断点穿越：翻转 matches 并派发 change。 */
  flip(): void {
    this.matches = !this.matches
    for (const fn of this.listeners) fn(new Event('change'))
  }
  get listenerCount(): number {
    return this.listeners.size
  }
}

let threeMq: FakeMQL
let twoMq: FakeMQL
let scope: EffectScope | undefined

/** 按初始断档预置 matches，stub matchMedia 并在 effect scope 内建立 composable。 */
function setup(threeMatches: boolean, twoMatches: boolean): Ref<Breakpoint> {
  threeMq = new FakeMQL(`(min-width: ${THREE_COL_MIN}px)`)
  threeMq.matches = threeMatches
  twoMq = new FakeMQL(`(min-width: ${TWO_COL_MIN}px)`)
  twoMq.matches = twoMatches
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      (query.includes(`${THREE_COL_MIN}`) ? threeMq : twoMq) as unknown as MediaQueryList,
  )
  scope = effectScope()
  return scope.run(() => useBreakpoint())!
}

afterEach(() => {
  scope?.stop()
  scope = undefined
  vi.restoreAllMocks()
})

describe('useBreakpoint', () => {
  it('初始 >=1280 → three（同步取 matches，无首帧闪烁）', () => {
    const bp = setup(true, true)
    expect(bp.value).toBe('three')
  })

  it('初始 [768,1280) → two', () => {
    const bp = setup(false, true)
    expect(bp.value).toBe('two')
  })

  it('初始 <768 → one', () => {
    const bp = setup(false, false)
    expect(bp.value).toBe('one')
  })

  it('change 事件驱动更新：one → two → three → one 逐档穿越', () => {
    const bp = setup(false, false)
    twoMq.flip() // 穿越两栏下限
    expect(bp.value).toBe('two')
    threeMq.flip() // 穿越三栏下限
    expect(bp.value).toBe('three')
    threeMq.flip()
    twoMq.flip() // 缩回单栏
    expect(bp.value).toBe('one')
  })

  it('单次跨档（three 直接掉到 one）也能正确回落', () => {
    const bp = setup(true, true)
    threeMq.flip()
    twoMq.flip()
    expect(bp.value).toBe('one')
  })

  it('effect scope 注销：stop 后移除全部监听，翻转 matches 不再更新', () => {
    const bp = setup(false, false)
    expect(threeMq.listenerCount).toBe(1)
    expect(twoMq.listenerCount).toBe(1)
    scope!.stop()
    expect(threeMq.listenerCount).toBe(0)
    expect(twoMq.listenerCount).toBe(0)
    twoMq.flip()
    threeMq.flip()
    expect(bp.value).toBe('one') // 保持注销前的值
  })
})
