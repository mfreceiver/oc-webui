/**
 * useRailSpace 单元测试：solveRailSpace 纯函数矩阵（中栏压力三级降级的精确语义）+
 * railTwoWidth clamp 三段 + useRailSpace 响应式封装（resize 驱动 / 参数 watch /
 * scope 销毁）+ MainShell CSS 镜像同步契约（轨道常量双侧同步的防漂移锁）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type ComputedRef, type Ref } from 'vue'
import {
  CENTER_PRESSURE,
  RAIL_THREE,
  TWO_RAIL_MAX,
  TWO_RAIL_MIN,
  railTwoWidth,
} from './shellConstants'
import {
  solveRailSpace,
  useRailSpace,
  type RailSpaceState,
  type RailTier,
} from './useRailSpace'
import mainShellSource from '../views/MainShell.vue?raw'

/* ------------------------------------------------------------------------- *
 * solveRailSpace 纯函数矩阵（校验样例与边界全覆盖）
 * ------------------------------------------------------------------------- */

type SolveCase = [
  name: string,
  vw: number,
  tier: RailTier,
  wantLeft: boolean,
  wantRight: boolean,
  expected: RailSpaceState,
]

const F = { leftAuto: false, rightAuto: false, releaseLeft: false, releaseRight: false }

const SOLVE_MATRIX: SolveCase[] = [
  // ---- three 档（rail 恒 400；shellW = min(vw, 1800)）----
  ['three@1800 双开：空间充足 → 全 false（现有行为零变化）', 1800, 'three', true, true, F],
  ['three@2000 超 shell 上限：按 1800 计 → 同 1800', 2000, 'three', true, true, F],
  ['three@1520 双开：centerReserved=720 恰不触发（边界含 720）', 1520, 'three', true, true, F],
  [
    'three@1500 双开：centerReserved=700 → 右轨自动折叠并让渡；释放后 1100 ≥ 720，左轨保留',
    1500, 'three', true, true,
    { leftAuto: false, rightAuto: true, releaseLeft: false, releaseRight: true },
  ],
  [
    'three@1400 用户折右：非 auto 折叠但空间仍不足 → 右轨同样让渡（含手动折叠情形）',
    1400, 'three', true, false,
    { leftAuto: false, rightAuto: false, releaseLeft: false, releaseRight: true },
  ],
  ['three@1600 用户折右：空间充足 → 轨道保留（对称哲学不变）', 1600, 'three', true, false, F],
  [
    'three@1280 双开：下限处右轨让渡后 880 ≥ 720，左轨保留',
    1280, 'three', true, true,
    { leftAuto: false, rightAuto: true, releaseLeft: false, releaseRight: true },
  ],
  [
    'three@1300 wantLeft=false：!wantLeft 不产生 leftAuto，且 900 ≥ 720 轨道不让渡',
    1300, 'three', false, true,
    { leftAuto: false, rightAuto: true, releaseLeft: false, releaseRight: true },
  ],
  // ---- two 档（rail = clamp(280, 30vw, 320)；右栏本是抽屉 → rightHidden 恒真）----
  [
    'two@768：rail 280（30vw 钳到下限），右轨让渡后 488 < 720 → 左轨也自动折叠',
    768, 'two', true, true,
    { leftAuto: true, rightAuto: false, releaseLeft: true, releaseRight: true },
  ],
  [
    'two@933：rail 280（279.9 钳到下限），centerAfterRight 653 < 720 → 左轨折叠',
    933, 'two', true, true,
    { leftAuto: true, rightAuto: false, releaseLeft: true, releaseRight: true },
  ],
  [
    'two@1024：rail 307.2，centerAfterRight 716.8 < 720 → 左轨折叠',
    1024, 'two', true, true,
    { leftAuto: true, rightAuto: false, releaseLeft: true, releaseRight: true },
  ],
  [
    'two@1040：rail 312，centerAfterRight 728 ≥ 720 → 左轨保留',
    1040, 'two', true, true,
    { leftAuto: false, rightAuto: false, releaseLeft: false, releaseRight: true },
  ],
  [
    'two@1100：rail 320（330 钳到上限），centerAfterRight 780 ≥ 720 → 左轨保留',
    1100, 'two', true, true,
    { leftAuto: false, rightAuto: false, releaseLeft: false, releaseRight: true },
  ],
  [
    'two@1279：近 three 断点，仅空置对称右轨让渡，左轨保留（959 ≥ 720）',
    1279, 'two', true, true,
    { leftAuto: false, rightAuto: false, releaseLeft: false, releaseRight: true },
  ],
  [
    'two@800 wantLeft=false：leftAuto 不触发（非用户意图），但 520 < 720 轨道仍让渡',
    800, 'two', false, true,
    { leftAuto: false, rightAuto: false, releaseLeft: true, releaseRight: true },
  ],
  // ---- one 档（双侧抽屉、无轨道概念）----
  ['one 档：与视口/意图无关，全 false', 320, 'one', true, true, F],
  ['one 档（双侧意图关闭）：全 false', 700, 'one', false, false, F],
]

describe('solveRailSpace 纯函数矩阵', () => {
  it.each(SOLVE_MATRIX)('%s', (_name, vw, tier, wantLeft, wantRight, expected) => {
    expect(solveRailSpace(vw, tier, wantLeft, wantRight)).toEqual(expected)
  })

  it('常量与压力阈值锁定（CSS/JS 双侧同步的数值源）', () => {
    expect(CENTER_PRESSURE).toBe(720)
    expect(RAIL_THREE).toBe(400)
    expect(TWO_RAIL_MIN).toBe(280)
    expect(TWO_RAIL_MAX).toBe(320)
  })

  it('纯函数无记忆：同参数重复求值结果一致', () => {
    expect(solveRailSpace(1500, 'three', true, true)).toEqual(
      solveRailSpace(1500, 'three', true, true),
    )
  })
})

/* ------------------------------------------------------------------------- *
 * railTwoWidth：CSS clamp(280px, 30vw, 320px) 的 JS 镜像
 * ------------------------------------------------------------------------- */

describe('railTwoWidth clamp 三段', () => {
  it.each([
    ['下限段：30vw < 280 → 280', 700, 280],
    ['下限边界：933.33 → ≈280', 933.33, 280],
    ['中段：1000 → 300', 1000, 300],
    ['中段：1024 → 307.2', 1024, 307.2],
    ['上限段：1200 → 320', 1200, 320],
  ])('%s', (_name, vw, expected) => {
    expect(railTwoWidth(vw)).toBeCloseTo(expected, 6)
  })
})

/* ------------------------------------------------------------------------- *
 * useRailSpace 响应式封装
 * ------------------------------------------------------------------------- */

/** 钉/变视口宽：useRailSpace 经 window resize 监听读 innerWidth。 */
function setViewportWidth(w: number): void {
  vi.stubGlobal('innerWidth', w)
  window.dispatchEvent(new Event('resize'))
}

interface SpaceHandle {
  tier: Ref<RailTier>
  wantLeft: Ref<boolean>
  wantRight: Ref<boolean>
  space: ComputedRef<RailSpaceState>
  stop(): void
}

/** effectScope 内创建（onScopeDispose 依赖活跃作用域），返回可控参数 + 求值句柄。 */
function createSpace(): SpaceHandle {
  const tier = ref<RailTier>('three')
  const wantLeft = ref(true)
  const wantRight = ref(true)
  const scope = effectScope()
  const space = scope.run(() => useRailSpace(tier, wantLeft, wantRight))!
  return { tier, wantLeft, wantRight, space, stop: () => scope.stop() }
}

describe('useRailSpace 响应式封装', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('setup 即时求值：创建时快照当前 innerWidth（1500 → rightAuto 立即成立）', () => {
    vi.stubGlobal('innerWidth', 1500)
    const h = createSpace()
    expect(h.space.value).toEqual({
      leftAuto: false, rightAuto: true, releaseLeft: false, releaseRight: true,
    })
    h.stop()
  })

  it('resize 驱动重算：1600（全 false）→ 1500（右轨折叠）→ 1300（让渡）→ 1600（恢复）', () => {
    vi.stubGlobal('innerWidth', 1600)
    const h = createSpace()
    expect(h.space.value).toEqual(F)

    setViewportWidth(1500)
    expect(h.space.value.rightAuto).toBe(true)
    expect(h.space.value.releaseRight).toBe(true)
    expect(h.space.value.leftAuto).toBe(false)

    setViewportWidth(1300)
    expect(h.space.value.releaseRight).toBe(true)
    expect(h.space.value.leftAuto).toBe(false)

    setViewportWidth(1600)
    expect(h.space.value).toEqual(F)
    h.stop()
  })

  it('参数 watch：tier / wantLeft / wantRight 任一变化即时重算', () => {
    vi.stubGlobal('innerWidth', 1300)
    const h = createSpace()
    // three@1300 双开：右轨 auto 折叠。
    expect(h.space.value.rightAuto).toBe(true)

    // wantRight=false：rightAuto 清除，但右轨仍让渡（手动折叠 + 空间不足）。
    h.wantRight.value = false
    expect(h.space.value.rightAuto).toBe(false)
    expect(h.space.value.releaseRight).toBe(true)

    h.wantRight.value = true
    // 同宽改档 two@1300：rail 320、centerReserved 660 < 720 → 右轨让渡；centerAfterRight 980 ≥ 720 → 左轨保留。
    h.tier.value = 'two'
    expect(h.space.value).toEqual({
      leftAuto: false, rightAuto: false, releaseLeft: false, releaseRight: true,
    })

    // wantLeft=false：leftAuto 不成立，但让渡照常（!wantLeft 分支）。
    h.wantLeft.value = false
    expect(h.space.value.leftAuto).toBe(false)
    expect(h.space.value.releaseLeft).toBe(false) // 980 ≥ 720：不让渡
    h.stop()
  })

  it('作用域销毁：resize 监听随 scope.stop 移除，销毁后求值冻结在旧快照', () => {
    vi.stubGlobal('innerWidth', 1600)
    const h = createSpace()
    expect(h.space.value).toEqual(F)
    h.stop()
    setViewportWidth(1300)
    // 监听已移除 → vw 快照不再更新，computed 维持最后状态。
    expect(h.space.value).toEqual(F)
  })
})

/* ------------------------------------------------------------------------- *
 * CSS 镜像同步：MainShell 轨道常量改动必须双侧同步（防 CSS 单独漂移）
 * ------------------------------------------------------------------------- */

describe('MainShell CSS 镜像同步契约', () => {
  it('轨道宽常量由 shellConstants 驱动 inline style（--shell-three-rail / --shell-two-rail）', () => {
    // inline style 模板字面量：`${RAIL_THREE}px` → "400px"
    expect(mainShellSource).toContain(`RAIL_THREE}px`)
    // clamp 由模板拼装：`clamp(${TWO_RAIL_MIN}px, ${TWO_RAIL_VW * 100}vw, ${TWO_RAIL_MAX}px)`
    expect(mainShellSource).toContain(`TWO_RAIL_MIN}px`)
    expect(mainShellSource).toContain(`TWO_RAIL_VW * 100}vw`)
    expect(mainShellSource).toContain(`TWO_RAIL_MAX}px`)
    // clamp 字面量数值与 JS 常量锁定（RAIL/CLAMP 双源防漂移）。
    expect([TWO_RAIL_MIN, TWO_RAIL_MAX]).toEqual([280, 320])
  })
})
