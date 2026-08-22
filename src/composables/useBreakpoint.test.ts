// useBreakpoint 单测（B2 几何批：tier 合并）：断档 one/desktop，768 单边界。
// happy-dom 的 matchMedia matches 不可随宽度手动变化，这里用可控的假
// MediaQueryList spyOn(window, 'matchMedia')，手动翻转 matches 并派发
// change 事件，验证初始断档、响应式更新与 effect scope 注销。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope, type Ref } from 'vue'
import { DESKTOP_MIN, useBreakpoint, type Breakpoint } from './useBreakpoint'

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

let desktopMq: FakeMQL
let scope: EffectScope | undefined

/** 按初始断档预置 matches，stub matchMedia 并在 effect scope 内建立 composable。 */
function setup(desktopMatches: boolean): Ref<Breakpoint> {
  desktopMq = new FakeMQL(`(min-width: ${DESKTOP_MIN}px)`)
  desktopMq.matches = desktopMatches
  vi.spyOn(window, 'matchMedia').mockImplementation(() => desktopMq as unknown as MediaQueryList)
  scope = effectScope()
  return scope.run(() => useBreakpoint())!
}

afterEach(() => {
  scope?.stop()
  scope = undefined
  vi.restoreAllMocks()
})

describe('useBreakpoint（B2：one/desktop 合并）', () => {
  it('初始 >=768 → desktop（同步取 matches，无首帧闪烁）', () => {
    const bp = setup(true)
    expect(bp.value).toBe('desktop')
  })

  it('初始 <768 → one', () => {
    const bp = setup(false)
    expect(bp.value).toBe('one')
  })

  it('change 事件驱动更新：one → desktop → one 穿越', () => {
    const bp = setup(false)
    desktopMq.flip() // 穿越桌面下限
    expect(bp.value).toBe('desktop')
    desktopMq.flip() // 缩回单栏
    expect(bp.value).toBe('one')
  })

  it('effect scope 注销：stop 后移除监听，翻转 matches 不再更新', () => {
    const bp = setup(false)
    expect(desktopMq.listenerCount).toBe(1)
    scope!.stop()
    expect(desktopMq.listenerCount).toBe(0)
    desktopMq.flip()
    expect(bp.value).toBe('one') // 保持注销前的值
  })
})
