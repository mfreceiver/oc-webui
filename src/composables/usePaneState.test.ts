/**
 * usePaneState 单元测试（B1 状态机批）。
 * 覆盖：solvePaneSpace 纯函数矩阵（(S, want, hist) 纯映射：DOCKED/HIDDEN/AUTO_HIDDEN/
 * FLOATING/DRAWER 归一化枚举 + 迟滞带 720/800 防往复）+ want localStorage 持久化 +
 * usePaneSpace 响应式封装（resize 迟滞 / toggle 转换表 / Esc 收浮窗 / 断档迁移 /
 * scope 销毁）+ railTwoWidth clamp 三段（自 useRailSpace.test.ts 迁移）+
 * MainShell CSS 镜像同步契约（防漂移锁，自 useRailSpace.test.ts 迁移）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type ComputedRef, type Ref } from 'vue'
import {
  CENTER_PRESSURE,
  CENTER_RESTORE,
  RAIL_THREE,
  TWO_RAIL_MAX,
  TWO_RAIL_MIN,
  railTwoWidth,
} from './shellConstants'
import {
  loadPaneWant,
  PANE_WANT_STORAGE_KEY,
  savePaneWant,
  solvePaneSpace,
  usePaneSpace,
  type PaneSpaceState,
  type RailHist,
  type RailTier,
} from './usePaneState'
import mainShellSource from '../views/MainShell.vue?raw'

/* ------------------------------------------------------------------------- *
 * solvePaneSpace 纯函数矩阵（(S, want, hist) 映射：几何 + 状态归一化）
 * ------------------------------------------------------------------------- */

const DOCKED = { state: 'DOCKED', dockable: true, occupiesRail: true } as const
const HIDDEN = (dockable = false) => ({ state: 'HIDDEN', dockable, occupiesRail: false })
const AUTO_HIDDEN = (dockable = false) => ({ state: 'AUTO_HIDDEN', dockable, occupiesRail: false })

/** 期望快捷构造：左右解 + 下一帧 hist 建议。 */
function expectSpace(
  left: { state: string; dockable: boolean; occupiesRail: boolean },
  right: { state: string; dockable: boolean; occupiesRail: boolean },
  histNext: { left: boolean; right: boolean },
): PaneSpaceState {
  return { left: left as PaneSpaceState['left'], right: right as PaneSpaceState['right'], histNext }
}

type SolveCase = [
  name: string,
  vw: number,
  tier: RailTier,
  wantLeft: boolean,
  wantRight: boolean,
  hist: RailHist,
  expected: PaneSpaceState,
]

const HH = { left: true, right: true } // hist：上一帧双侧 dock

const SOLVE_MATRIX: SolveCase[] = [
  // ---- three 档（rail 恒 400；shellW = min(vw, 1800)；centerReserved = shellW − 800）----
  ['three@1800 双开：centerReserved=1000 → 双 DOCKED', 1800, 'three', true, true, HH,
    expectSpace(DOCKED, DOCKED, { left: true, right: true })],
  ['three@2000 超 shell 上限按 1800 计', 2000, 'three', true, true, HH,
    expectSpace(DOCKED, DOCKED, { left: true, right: true })],
  ['three@1520：centerReserved=720 恰不触发（压力阈值含等号）', 1520, 'three', true, true, HH,
    expectSpace(DOCKED, DOCKED, { left: true, right: true })],
  ['three@1500：centerReserved=700 < 720 → 右 AUTO_HIDDEN；让渡后 1100 左 DOCKED', 1500, 'three', true, true, HH,
    expectSpace(DOCKED, AUTO_HIDDEN(false), { left: true, right: false })],
  ['three@1280 下限：右 AUTO_HIDDEN；让渡后 880 ≥ 720 左 DOCKED', 1280, 'three', true, true, HH,
    expectSpace(DOCKED, AUTO_HIDDEN(false), { left: true, right: false })],
  ['three@1400 用户藏右（want=false）：右 HIDDEN 不占轨；1000 ≥ 720 左 DOCKED', 1400, 'three', true, false, HH,
    expectSpace(DOCKED, HIDDEN(false), { left: true, right: false })],
  // ---- 迟滞带 [720, 800)：dock 布尔快照决定用哪一侧阈值 ----
  ['three@1560 hist.right=true（上一帧 dock）：760 ≥ 720 不卸载 → 右 DOCKED', 1560, 'three', true, true, HH,
    expectSpace(DOCKED, DOCKED, { left: true, right: true })],
  ['three@1560 hist.right=false（已卸载）：760 < 800 带内不恢复 → 右 AUTO_HIDDEN（防往复）', 1560, 'three', true, true, { left: true, right: false },
    expectSpace(DOCKED, AUTO_HIDDEN(false), { left: true, right: false })],
  ['three@1600 hist.right=false：800 ≥ 800 恢复阈值含等号 → 右 DOCKED', 1600, 'three', true, true, { left: true, right: false },
    expectSpace(DOCKED, DOCKED, { left: true, right: true })],
  ['three@1599 hist.right=false：799 < 800 仍未恢复 → AUTO_HIDDEN', 1599, 'three', true, true, { left: true, right: false },
    expectSpace(DOCKED, AUTO_HIDDEN(false), { left: true, right: false })],
  // ---- HIDDEN / FLOATING 占位语义 ----
  ['three@1600 用户藏右（宽视口）：右 HIDDEN 轨道即释放（occupiesRail=false，新哲学）', 1600, 'three', true, false, HH,
    expectSpace(DOCKED, HIDDEN(false), { left: true, right: false })],
  ['three@1300 用户藏左（wantLeft=false）：左 HIDDEN + 右 AUTO_HIDDEN → 双轨释放', 1300, 'three', false, true, HH,
    expectSpace(HIDDEN(false), AUTO_HIDDEN(false), { left: false, right: false })],
  // ---- two 档（rail = clamp(280, 30vw, 320)；右栏抽屉化恒不占轨；压力量 = V − rail）----
  ['two@768：rail 280，488 < 720 → 左 AUTO_HIDDEN；右 HIDDEN 恒不占轨', 768, 'two', true, true, HH,
    expectSpace(AUTO_HIDDEN(false), HIDDEN(false), { left: false, right: true })],
  ['two@1024：rail 307.2，716.8 < 720 → 左 AUTO_HIDDEN', 1024, 'two', true, true, HH,
    expectSpace(AUTO_HIDDEN(false), HIDDEN(false), { left: false, right: true })],
  ['two@1040：rail 312，728 ≥ 720 → 左 DOCKED（hist.left=true 压力阈值侧）', 1040, 'two', true, true, HH,
    expectSpace(DOCKED, HIDDEN(false), { left: true, right: true })],
  ['two@1040 hist.left=false：728 < 800 带内不恢复 → 左 AUTO_HIDDEN（迟滞）', 1040, 'two', true, true, { left: false, right: true },
    expectSpace(AUTO_HIDDEN(false), HIDDEN(false), { left: false, right: true })],
  ['two@1200：rail 320，880 ≥ 800 → 左 DOCKED（hist.left=false 恢复侧）', 1200, 'two', true, true, { left: false, right: true },
    expectSpace(DOCKED, HIDDEN(false), { left: true, right: true })],
  ['two@800 wantLeft=false：左 HIDDEN（用户意图优先，非压力态）', 800, 'two', false, true, HH,
    expectSpace(HIDDEN(false), HIDDEN(false), { left: false, right: true })],
  // ---- one 档（双侧抽屉，状态机不适用；histNext 记 want 保持断档往返无扰动）----
  ['one 档：与视口无关双 DRAWER 不占轨；histNext=want', 320, 'one', true, true, HH,
    expectSpace({ state: 'DRAWER', dockable: true, occupiesRail: false },
      { state: 'DRAWER', dockable: true, occupiesRail: false }, { left: true, right: true })],
  ['one 档（双侧偏好关）：DRAWER + dockable=false', 700, 'one', false, false, HH,
    expectSpace({ state: 'DRAWER', dockable: false, occupiesRail: false },
      { state: 'DRAWER', dockable: false, occupiesRail: false }, { left: false, right: false })],
]

describe('solvePaneSpace 纯函数矩阵', () => {
  it.each(SOLVE_MATRIX)('%s', (_name, vw, tier, wantLeft, wantRight, hist, expected) => {
    expect(solvePaneSpace(vw, tier, wantLeft, wantRight, false, false, hist)).toEqual(expected)
  })

  it('floated 参与 FLOATING 归约：左浮窗优先于 dock 判定（three@1600 左 FLOATING）', () => {
    const s = solvePaneSpace(1600, 'three', true, true, true, false, HH)
    expect(s.left).toEqual({ state: 'FLOATING', dockable: true, occupiesRail: false })
    expect(s.right).toEqual(DOCKED)
  })

  it('迟滞常量锁定：压力 720 / 恢复 800（Δ80 防往复带）', () => {
    expect(CENTER_PRESSURE).toBe(720)
    expect(CENTER_RESTORE).toBe(800)
    expect(RAIL_THREE).toBe(400)
    expect([TWO_RAIL_MIN, TWO_RAIL_MAX]).toEqual([280, 320])
  })

  it('纯函数无记忆：同参数重复求值结果一致（hist 仅经显式参数进入）', () => {
    expect(solvePaneSpace(1560, 'three', true, true, false, false, { left: true, right: false }))
      .toEqual(solvePaneSpace(1560, 'three', true, true, false, false, { left: true, right: false }))
  })
})

/* ------------------------------------------------------------------------- *
 * want 持久化（localStorage，版本前缀 key，与未来拖拽宽度分开）
 * ------------------------------------------------------------------------- */

describe('want 持久化', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('默认值：无存储时 {left:true, right:true}', () => {
    localStorage.clear()
    expect(loadPaneWant()).toEqual({ left: true, right: true })
  })

  it('round-trip：save 后 load 读回', () => {
    savePaneWant({ left: false, right: true })
    expect(loadPaneWant()).toEqual({ left: false, right: true })
    savePaneWant({ left: true, right: false })
    expect(loadPaneWant()).toEqual({ left: true, right: false })
  })

  it('坏值防御：非 JSON / 非布尔字段 → 字段级回退默认 true', () => {
    localStorage.setItem(PANE_WANT_STORAGE_KEY, 'not-json')
    expect(loadPaneWant()).toEqual({ left: true, right: true })
    localStorage.setItem(PANE_WANT_STORAGE_KEY, '{"left":"x","right":false}')
    expect(loadPaneWant()).toEqual({ left: true, right: false })
  })
})

/* ------------------------------------------------------------------------- *
 * usePaneSpace 响应式封装
 * ------------------------------------------------------------------------- */

function setViewportWidth(w: number): void {
  vi.stubGlobal('innerWidth', w)
  window.dispatchEvent(new Event('resize'))
}

interface PanesHandle {
  tier: Ref<RailTier>
  wantLeft: Ref<boolean>
  wantRight: Ref<boolean>
  space: ComputedRef<PaneSpaceState>
  toggleLeft(): void
  toggleRight(): void
  closeFloats(): void
  floatOpen: ComputedRef<boolean>
  stop(): void
}

function createPanes(vw = 1600, tier: RailTier = 'three'): PanesHandle {
  vi.stubGlobal('innerWidth', vw)
  const tierRef = ref<RailTier>(tier)
  const wantLeft = ref(true)
  const wantRight = ref(true)
  const scope = effectScope()
  const panes = scope.run(() => usePaneSpace(tierRef, wantLeft, wantRight))!
  return {
    tier: tierRef, wantLeft, wantRight,
    space: panes.space,
    toggleLeft: panes.toggleLeft,
    toggleRight: panes.toggleRight,
    closeFloats: panes.closeFloats,
    floatOpen: panes.floatOpen,
    stop: () => scope.stop(),
  }
}

describe('usePaneSpace 响应式封装', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('setup 即时求值：1500 → 右 AUTO_HIDDEN 左 DOCKED（hist 初值按 dock 假定）', () => {
    const h = createPanes(1500)
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    expect(h.space.value.left.state).toBe('DOCKED')
    h.stop()
  })

  it('迟滞带内无往复：1600 → 1500（卸载）→ 1560（带内保持 AUTO_HIDDEN）→ 1600（恢复 DOCKED）', async () => {
    const h = createPanes(1600)
    expect(h.space.value.right.state).toBe('DOCKED')

    setViewportWidth(1500)
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    await nextTick() // hist 快照写入（上一帧 dock=false）

    setViewportWidth(1560) // 720 ≤ 760 < 800 迟滞带
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN') // 不往复
    await nextTick()

    setViewportWidth(1600) // 800 恢复阈值
    expect(h.space.value.right.state).toBe('DOCKED')
    h.stop()
  })

  it('转换·点击开关：DOCKED → HIDDEN（want=false，轨道释放 occupiesRail=false）', () => {
    const h = createPanes(1600)
    h.toggleRight()
    expect(h.wantRight.value).toBe(false)
    expect(h.space.value.right).toEqual({ state: 'HIDDEN', dockable: false, occupiesRail: false })
    h.stop()
  })

  it('转换·点击开关：HIDDEN → 空间不足一次直达 FLOATING(origin=HIDDEN)（双击 bug 回归）', async () => {
    const h = createPanes(1600)
    h.toggleRight() // → HIDDEN（want=false）
    await nextTick()
    setViewportWidth(1300) // 进入压力区：want=false 仍 HIDDEN
    await nextTick()

    h.toggleRight() // 一次点击：want=true + 重算后 !dockable → 直达浮窗
    expect(h.wantRight.value).toBe(true)
    expect(h.space.value.right.state).toBe('FLOATING')
    expect(h.space.value.right.occupiesRail).toBe(false)
    expect(h.floatOpen.value).toBe(true)
    h.stop()
  })

  it('转换·点击开关：HIDDEN → 空间充足直接 DOCKED（不绕浮窗）', () => {
    const h = createPanes(1600)
    h.toggleRight() // → HIDDEN
    h.toggleRight() // 1600 空间充足 → 一次点击回 DOCKED
    expect(h.space.value.right.state).toBe('DOCKED')
    expect(h.floatOpen.value).toBe(false)
    h.stop()
  })

  it('转换·点击开关：AUTO_HIDDEN → FLOATING(origin=AUTO_HIDDEN)（want 不动）；Esc → 回 AUTO_HIDDEN', async () => {
    const h = createPanes(1500)
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    h.toggleRight()
    expect(h.wantRight.value).toBe(true) // 偏好零污染
    expect(h.space.value.right.state).toBe('FLOATING')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    expect(h.wantRight.value).toBe(true)
    expect(h.floatOpen.value).toBe(false)
    h.stop()
  })

  it('转换·关浮窗回 origin：HIDDEN-origin 关浮窗 → want 回写 false（回 HIDDEN）', async () => {
    const h = createPanes(1600)
    h.toggleRight() // HIDDEN
    await nextTick()
    setViewportWidth(1300)
    await nextTick()
    h.toggleRight() // → FLOATING(origin=HIDDEN)
    expect(h.space.value.right.state).toBe('FLOATING')

    h.closeFloats()
    expect(h.wantRight.value).toBe(false) // 回 origin=HIDDEN
    expect(h.space.value.right.state).toBe('HIDDEN')
    h.stop()
  })

  it('转换·resize 解除压力：FLOATING 自动回 DOCKED（浮窗清除，无需点击）', async () => {
    const h = createPanes(1300)
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    h.toggleRight()
    expect(h.space.value.right.state).toBe('FLOATING')

    setViewportWidth(1600)
    await nextTick()
    expect(h.space.value.right.state).toBe('DOCKED')
    expect(h.floatOpen.value).toBe(false)
    h.stop()
  })

  it('转换·断档 DESKTOP→MOBILE：浮窗关闭、want 保留', async () => {
    const h = createPanes(1300)
    h.toggleRight() // FLOATING
    expect(h.floatOpen.value).toBe(true)
    h.tier.value = 'one'
    await nextTick()
    expect(h.floatOpen.value).toBe(false)
    expect(h.wantRight.value).toBe(true) // 偏好保留
    h.stop()
  })

  it('作用域销毁：resize 监听随 scope.stop 移除，销毁后求值冻结', async () => {
    const h = createPanes(1600)
    expect(h.space.value.right.state).toBe('DOCKED')
    h.stop()
    setViewportWidth(1300)
    expect(h.space.value.right.state).toBe('DOCKED') // vw 快照不再更新
  })
})

/* ------------------------------------------------------------------------- *
 * railTwoWidth：CSS clamp(280px, 30vw, 320px) 的 JS 镜像（自 useRailSpace.test.ts 迁移）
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
 * CSS 镜像同步契约（自 useRailSpace.test.ts 迁移 + B1 轨道释放新契约）
 * ------------------------------------------------------------------------- */

describe('MainShell CSS 镜像同步契约', () => {
  it('轨道宽常量由 shellConstants 驱动 inline style（--shell-three-rail / --shell-two-rail）', () => {
    expect(mainShellSource).toContain(`RAIL_THREE}px`)
    expect(mainShellSource).toContain(`TWO_RAIL_MIN}px`)
    expect(mainShellSource).toContain(`TWO_RAIL_VW * 100}vw`)
    expect(mainShellSource).toContain(`TWO_RAIL_MAX}px`)
    expect([TWO_RAIL_MIN, TWO_RAIL_MAX]).toEqual([280, 320])
  })

  it('B1 轨道释放：no-* 类覆写 grid-template-columns（对应轨宽 0，中栏扩张）', () => {
    // three 无右：400 | 1fr | 0
    expect(mainShellSource).toMatch(
      /\.shell--three\.shell--three-no-right\)\s*\{[^}]*grid-template-columns:\s*var\(--shell-three-rail\)\s+minmax\(0,\s*1fr\)\s+0/,
    )
    // three 无左：0 | 1fr | 400
    expect(mainShellSource).toMatch(
      /\.shell--three\.shell--three-no-left\)\s*\{[^}]*grid-template-columns:\s*0\s+minmax\(0,\s*1fr\)\s+var\(--shell-three-rail\)/,
    )
    // three 双无：0 | 1fr | 0
    expect(mainShellSource).toMatch(
      /\.shell--three\.shell--three-no-left\.shell--three-no-right\)\s*\{[^}]*grid-template-columns:\s*0\s+minmax\(0,\s*1fr\)\s+0/,
    )
    // two 恒无右（右栏抽屉化不占轨）：rail | 1fr | 0
    expect(mainShellSource).toMatch(
      /\.shell--two\.shell--two-no-right\)\s*\{[^}]*grid-template-columns:\s*var\(--shell-two-rail\)\s+minmax\(0,\s*1fr\)\s+0/,
    )
    // two 无左：0 | 1fr | 0
    expect(mainShellSource).toMatch(
      /\.shell--two\.shell--two-no-left\.shell--two-no-right\)\s*\{[^}]*grid-template-columns:\s*0\s+minmax\(0,\s*1fr\)\s+0/,
    )
    // 旧对称空轨 release-* 类已删除
    expect(mainShellSource).not.toMatch(/shell--release-(?:left|right)/)
  })
})
