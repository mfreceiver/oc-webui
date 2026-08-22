/**
 * usePaneState 单元测试（B2 几何批：吃余量流体轨 + 统一 DESKTOP 求解）。
 * 覆盖：solvePaneSpace 纯函数分档矩阵（oracle A–H 分档表）+ dock 迟滞（左
 * 640/720、右 stay800 / restore 1080·pin880）+ K(V)=min(C,1080) 升窗单调扫描
 * + 固定 V 迭代收敛（无往复）+ 宽度分配优先级（中栏下限 > dock 最小宽 > 帽 >
 * R 生长 +80 > L 生长 +100 > gutter）+ want/pin localStorage 持久化 +
 * usePaneSpace 响应式封装（转换表 / Esc / pin 交互 / 断档 / scope 销毁）+
 * MainShell CSS 镜像同步契约（变量驱动统一模板）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type ComputedRef, type Ref } from 'vue'
import {
  C_CAP,
  C_FLOOR,
  L_MAX,
  L_MIN,
  R_MAX,
  R_MIN,
  SHELL_MAX_WIDTH,
} from './shellConstants'
import {
  clampPaneWidth,
  loadPanePin,
  loadPaneWant,
  loadPaneWidths,
  PANE_PIN_STORAGE_KEY,
  PANE_WANT_STORAGE_KEY,
  PANE_WIDTHS_STORAGE_KEY,
  savePanePin,
  savePaneWant,
  savePaneWidths,
  solvePaneSpace,
  usePaneSpace,
  type PaneSpaceState,
  type PaneSolve,
  type RailHist,
  type RailTier,
} from './usePaneState'
import mainShellSource from '../views/MainShell.vue?raw'

const FF = { left: false, right: false } // hist：上一帧双侧未 dock（升窗/新鲜评估侧）
const TT = { left: true, right: true } // hist：上一帧双侧 dock（保持侧）

/** 迭代求解到 hist 不动点（纯函数无副作用，收敛 ≤ 3 次）。 */
function converge(
  vw: number,
  tier: RailTier = 'desktop',
  wantLeft = true,
  wantRight = true,
  floatedLeft = false,
  floatedRight = false,
  pinnedRight = false,
  hist: RailHist = FF,
): PaneSpaceState {
  let h = hist
  for (let i = 0; i < 10; i++) {
    const s = solvePaneSpace(vw, tier, wantLeft, wantRight, floatedLeft, floatedRight, pinnedRight, h)
    if (s.histNext.left === h.left && s.histNext.right === h.right) return s
    h = s.histNext
  }
  throw new Error(`solvePaneSpace(${vw}) 未收敛（hist 振荡）`)
}

function solve(
  state: PaneSolve['state'],
  dockable: boolean,
  width: number,
): PaneSolve {
  return { state, dockable, occupiesRail: state === 'DOCKED', width } as PaneSolve
}

/** 期望快捷构造：左/右解 + center + histNext。 */
function expectSpace(
  left: PaneSolve,
  right: PaneSolve,
  center: number,
  histNext: RailHist,
): PaneSpaceState {
  return { left, right, center, histNext }
}

/* ------------------------------------------------------------------------- *
 * 分档矩阵（oracle 分档表：want 双 true、未 pin、升窗路径 hist 从 FF 收敛）
 * ------------------------------------------------------------------------- */

const DOCKED_L = (width: number) => solve('DOCKED', true, width)
const DOCKED_R = (width: number, dockable = true) => solve('DOCKED', dockable, width)
const AH = (dockable: boolean) => solve('AUTO_HIDDEN', dockable, 0)

describe('solvePaneSpace 分档矩阵（desktop 统一求解）', () => {
  it.each([
    // ---- B 带 768–939：双 float（左 dock 需 S≥1020；右 K_after=S−320 不足）----
    ['B@939 双 AUTO_HIDDEN，轨宽 0，center=939', 939,
      expectSpace(AH(false), AH(false), 939, { left: false, right: false })],
    // ---- D 带 1020–1699：左 dock L=300、右 float（自动 dock 需 S≥1700）----
    ['D@1020 左 DOCKED w300（dock@1020），右 AH；center=720=C_FLOOR', 1020,
      expectSpace(DOCKED_L(300), AH(false), 720, { left: true, right: false })],
    ['D@1380 K 达 1080 封顶（center=1080）', 1380,
      expectSpace(DOCKED_L(300), AH(false), 1080, { left: true, right: false })],
    ['D@1500 右 AH：K_after=880<1080；L 不生长（slack<0），center=1200', 1500,
      expectSpace(DOCKED_L(300), AH(false), 1200, { left: true, right: false })],
    ['D@1699 右 AH：K_after=1079<1080（自动 dock@1700）', 1699,
      expectSpace(DOCKED_L(300), AH(false), 1399, { left: true, right: false })],
    // ---- G 带 1700–1799：右自动 dock R=320→400 吃 slack ----
    ['G@1700 右 DOCKED w320（1080≥1080），center=1080', 1700,
      expectSpace(DOCKED_L(300), DOCKED_R(320), 1080, { left: true, right: true })],
    ['G@1740 R 先长：slack=40 → R=360', 1740,
      expectSpace(DOCKED_L(300), DOCKED_R(360), 1080, { left: true, right: true })],
    ['G@1780 R 封顶 400', 1780,
      expectSpace(DOCKED_L(300), DOCKED_R(400), 1080, { left: true, right: true })],
    ['G@1790 R 封顶后 L 接力：slack=90 → R=400、L=310', 1790,
      expectSpace(DOCKED_L(310), DOCKED_R(400), 1080, { left: true, right: true })],
    // ---- H 带 ≥1800：冻结 L=320 + K1080 + R400（shell 上限）----
    ['H@1800 冻结：L=320、R=400、center=1080（总和=1800）', 1800,
      expectSpace(DOCKED_L(320), DOCKED_R(400), 1080, { left: true, right: true })],
    ['H@2560 超 shell 上限按 1800 计（同 1800）', 2560,
      expectSpace(DOCKED_L(320), DOCKED_R(400), 1080, { left: true, right: true })],
  ])('%s', (_name, vw, expected) => {
    expect(converge(vw)).toEqual(expected)
  })
})

/* ------------------------------------------------------------------------- *
 * 迟滞带（hist 侧决定阈值：左 640/720（C 带 940–1019）、右 800/1080·880）
 * ------------------------------------------------------------------------- */

describe('solvePaneSpace dock 迟滞', () => {
  it('左迟滞带 940–1019：hist=true 保持 dock（stay=640），hist=false 不恢复（restore=720）', () => {
    expect(converge(940, 'desktop', true, true, false, false, false, TT).left)
      .toEqual(solve('DOCKED', true, 300))
    expect(converge(1019, 'desktop', true, true, false, false, false, TT).left)
      .toEqual(solve('DOCKED', true, 300))
    expect(converge(1019, 'desktop', true, true, false, false, false, FF).left.state).toBe('AUTO_HIDDEN')
    expect(converge(939, 'desktop', true, true, false, false, false, TT).left.state).toBe('AUTO_HIDDEN')
  })

  it('右迟滞带 1420–1699：hist=true 保持 dock（stay=800）到 1419 才卸载', () => {
    expect(converge(1420, 'desktop', true, true, false, false, false, TT).right)
      .toEqual(solve('DOCKED', true, 320))
    expect(converge(1419, 'desktop', true, true, false, false, false, TT).right.state).toBe('AUTO_HIDDEN')
    // hist=false（升窗/新鲜评估）：未 pin 需 1080，1420 不复 dock（防往复）
    expect(converge(1420, 'desktop', true, true, false, false, false, FF).right.state).toBe('AUTO_HIDDEN')
  })

  it('pin 把右 dock 阈从 1080 降到 880（dock@1500）', () => {
    expect(converge(1500, 'desktop', true, true, false, false, true, FF).right)
      .toEqual(solve('DOCKED', true, 320))
    expect(converge(1499, 'desktop', true, true, false, false, true, FF).right.state).toBe('AUTO_HIDDEN')
    expect(converge(1699, 'desktop', true, true, false, false, true, FF).right.state).toBe('DOCKED')
    expect(converge(1699, 'desktop', true, true, false, false, false, FF).right.state).toBe('AUTO_HIDDEN')
  })
})

/* ------------------------------------------------------------------------- *
 * K(V) 单调扫描（升窗）+ 固定 V 收敛（降窗无往复）
 * ------------------------------------------------------------------------- */

describe('K(V) 核心不变量扫描', () => {
  it('升窗 768→2560（步长 4）：带内 K 单调不减；停靠事件恰为 1020/1700；封顶后恒 1080；dock 时 center≥C_FLOOR', () => {
    let hist: RailHist = FF // 从窄升窗
    let prevK = Number.NEGATIVE_INFINITY
    let prevDockL = false
    let prevDockR = false
    let capped = false
    const dockEvents: number[] = []
    for (let v = 768; v <= 2560; v += 4) {
      const s = solvePaneSpace(v, 'desktop', true, true, false, false, false, hist)
      const K = Math.min(s.center, C_CAP)
      const dockEvent = (s.left.occupiesRail && !prevDockL) || (s.right.occupiesRail && !prevDockR)
      if (dockEvent) {
        dockEvents.push(v)
        // 停靠事件唯一允许的 K 下降点：左轨换 300px（1020：1019→720），右轨在帽上无损（1700）
        expect(K).toBeGreaterThanOrEqual(C_FLOOR)
      } else {
        expect(K).toBeGreaterThanOrEqual(prevK) // 带内单调不减
      }
      if (s.left.occupiesRail || s.right.occupiesRail) {
        expect(s.center).toBeGreaterThanOrEqual(C_FLOOR) // 中栏下限为 dock 分配最高优先级
      }
      if (K >= C_CAP) capped = true
      if (capped) expect(K).toBe(C_CAP) // 封顶后生长只吃 slack，不再回落
      prevK = K
      prevDockL = s.left.occupiesRail
      prevDockR = s.right.occupiesRail
      hist = s.histNext
    }
    expect(dockEvents).toEqual([1020, 1700])
  })

  it('固定 V 迭代求解收敛：任意 hist 初值 ≤ 3 次达到不动点（无往复振荡）', () => {
    const starts: RailHist[] = [TT, FF, { left: true, right: false }, { left: false, right: true }]
    for (let v = 768; v <= 2560; v += 4) {
      for (const start of starts) {
        let h = start
        let s = solvePaneSpace(v, 'desktop', true, true, false, false, false, h)
        for (let i = 0; i < 3; i++) {
          if (s.histNext.left === h.left && s.histNext.right === h.right) break
          h = s.histNext
          s = solvePaneSpace(v, 'desktop', true, true, false, false, false, h)
        }
        expect([s.histNext.left, s.histNext.right]).toEqual([h.left, h.right])
      }
    }
  })
})

/* ------------------------------------------------------------------------- *
 * 宽度分配优先级（中栏下限 > dock 最小宽 > 帽 > R 生长 > L 生长 > gutter）
 * ------------------------------------------------------------------------- */

describe('宽度分配优先级', () => {
  it('帽截断：K<1080 时轨不吃余量（D 带 L 恒 300）', () => {
    expect(converge(1300).left.width).toBe(L_MIN)
    expect(converge(1500).left.width).toBe(L_MIN)
  })

  it('R 先长（+80 封顶）后 L 接力（+100 封顶），剩余 gutter 不侵占 K=1080', () => {
    expect(converge(1720).right.width).toBe(R_MIN + 20) // slack=20 全给 R
    expect(converge(1720).left.width).toBe(L_MIN)
    expect(converge(1800)).toEqual(
      expectSpace(solve('DOCKED', true, 320), solve('DOCKED', true, 400), 1080, TT),
    )
    expect(320 + R_MAX + C_CAP).toBe(SHELL_MAX_WIDTH) // H 带 1800 恰好吃满（L=320/R=400/K=1080）
  })

  it('单侧在位也吃余量：wantL=false@1800 → R=400、center=1400', () => {
    const s = converge(1800, 'desktop', false, true, false, false, false, FF)
    expect(s.left).toEqual(solve('HIDDEN', false, 0))
    expect(s.right).toEqual(solve('DOCKED', true, R_MAX))
    expect(s.center).toBe(1400)
  })

  it('wantL=true/wantR=false@1800 → L=400（左轨独享余量）、右 HIDDEN w0', () => {
    const s = converge(1800, 'desktop', true, false, false, false, false, FF)
    expect(s.left).toEqual(solve('DOCKED', true, L_MAX))
    expect(s.right).toEqual(solve('HIDDEN', false, 0))
    expect(s.center).toBe(1400)
  })

  it('双 HIDDEN@1800：轨宽 0，center=1800（全让渡）', () => {
    const s = converge(1800, 'desktop', false, false, false, false, false, FF)
    expect(s.left.width).toBe(0)
    expect(s.right.width).toBe(0)
    expect(s.center).toBe(1800)
  })

  it('AUTO_HIDDEN 右仍占 R_MIN 储备：1500（K_after=880<1080）左轨不越权生长', () => {
    // oracle D 带：C=S−300（至 1199@1499），余量留给潜在右轨而非中栏/左轨。
    expect(converge(1500).center).toBe(1200)
  })

  it('FLOATING 不占轨但占储备：1300 右浮窗 → center=1000（S−L300），dockable=false', () => {
    const s = converge(1300, 'desktop', true, true, false, true, false, FF)
    expect(s.right).toEqual(solve('FLOATING', false, 0))
    expect(s.left).toEqual(solve('DOCKED', true, 300))
    expect(s.center).toBe(1000)
  })

  it('one 档：双 DRAWER w0，histNext=want（断档往返无扰动）', () => {
    const s = solvePaneSpace(700, 'one', true, false, false, false, false, TT)
    expect(s.left).toEqual(solve('DRAWER', true, 0))
    expect(s.right).toEqual(solve('DRAWER', false, 0))
    expect(s.histNext).toEqual({ left: true, right: false })
  })
})

/* ------------------------------------------------------------------------- *
 * want / pin 持久化（localStorage，版本前缀 key）
 * ------------------------------------------------------------------------- */

describe('want / pin 持久化', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('want 默认值 + round-trip + 坏值字段级回退', () => {
    expect(loadPaneWant()).toEqual({ left: true, right: true })
    savePaneWant({ left: false, right: true })
    expect(loadPaneWant()).toEqual({ left: false, right: true })
    localStorage.setItem(PANE_WANT_STORAGE_KEY, '{"left":"x","right":false}')
    expect(loadPaneWant()).toEqual({ left: true, right: false })
  })

  it('pin 默认 false + round-trip + 坏值回退 false', () => {
    expect(loadPanePin()).toBe(false)
    savePanePin(true)
    expect(loadPanePin()).toBe(true)
    localStorage.setItem(PANE_PIN_STORAGE_KEY, 'not-json')
    expect(loadPanePin()).toBe(false)
    localStorage.setItem(PANE_PIN_STORAGE_KEY, '{"pinned":"x"}')
    expect(loadPanePin()).toBe(false)
  })

  it('pin key 与 want key 分离（独立演进）', () => {
    expect(PANE_WANT_STORAGE_KEY).toBe('oc-webui:pane-want:v1')
    expect(PANE_PIN_STORAGE_KEY).toBe('oc-webui:pane-pin:v1')
  })
})

/* ------------------------------------------------------------------------- *
 * usePaneSpace 响应式封装（转换表 / 迟滞 / pin / 断档 / scope）
 * ------------------------------------------------------------------------- */

function setViewportWidth(w: number): void {
  vi.stubGlobal('innerWidth', w)
  window.dispatchEvent(new Event('resize'))
}

interface PanesHandle {
  tier: Ref<RailTier>
  wantLeft: Ref<boolean>
  wantRight: Ref<boolean>
  pinnedRight: Ref<boolean>
  space: ComputedRef<PaneSpaceState>
  userWidths: { left: Ref<number | null>; right: Ref<number | null> }
  toggleLeft(): void
  toggleRight(): void
  togglePin(): void
  setPaneWidth(side: 'left' | 'right', w: number | null): void
  closeFloats(): void
  floatOpen: ComputedRef<boolean>
  stop(): void
}

function createPanes(vw = 1800, tier: RailTier = 'desktop'): PanesHandle {
  vi.stubGlobal('innerWidth', vw)
  const tierRef = ref<RailTier>(tier)
  const wantLeft = ref(true)
  const wantRight = ref(true)
  const scope = effectScope()
  const panes = scope.run(() => usePaneSpace(tierRef, wantLeft, wantRight))!
  return {
    tier: tierRef,
    wantLeft,
    wantRight,
    pinnedRight: panes.pinnedRight,
    space: panes.space,
    userWidths: panes.userWidths,
    toggleLeft: panes.toggleLeft,
    toggleRight: panes.toggleRight,
    togglePin: panes.togglePin,
    setPaneWidth: panes.setPaneWidth,
    closeFloats: panes.closeFloats,
    floatOpen: panes.floatOpen,
    stop: () => scope.stop(),
  }
}

describe('usePaneSpace 响应式封装', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('setup 即时求值：1800 → 左 DOCKED w320 / 右 DOCKED w400 / center=1080（H 带）', () => {
    const h = createPanes(1800)
    expect(h.space.value.left).toEqual(solve('DOCKED', true, 320))
    expect(h.space.value.right).toEqual(solve('DOCKED', true, 400))
    expect(h.space.value.center).toBe(1080)
    h.stop()
  })

  it('右迟滞无往复：1700（dock）→1600（stay）→1419（卸载）→1420（带内不恢复）→1700（恢复）', async () => {
    const h = createPanes(1700)
    expect(h.space.value.right.state).toBe('DOCKED')
    await nextTick() // hist 反馈落帧（watch 写 histNext），stay 侧阈值才生效
    setViewportWidth(1600) // K_after=980 ≥ 800 保持
    expect(h.space.value.right.state).toBe('DOCKED')
    await nextTick()
    setViewportWidth(1419) // 799 < 800 卸载
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    await nextTick()
    setViewportWidth(1420) // 带内 800 < 1080 不复 dock（防往复）
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    await nextTick()
    setViewportWidth(1700)
    expect(h.space.value.right.state).toBe('DOCKED')
    h.stop()
  })

  it('左迟滞无往复：1020（dock）→940（stay 640）→939（卸载）→1019（带内不恢复）→1020（恢复）', async () => {
    const h = createPanes(1020)
    expect(h.space.value.left.state).toBe('DOCKED')
    await nextTick() // hist 反馈落帧，stay 侧阈值才生效
    setViewportWidth(940)
    expect(h.space.value.left.state).toBe('DOCKED')
    await nextTick()
    setViewportWidth(939)
    expect(h.space.value.left.state).toBe('AUTO_HIDDEN')
    await nextTick()
    setViewportWidth(1019) // 719 < 720 不恢复
    expect(h.space.value.left.state).toBe('AUTO_HIDDEN')
    await nextTick()
    setViewportWidth(1020)
    expect(h.space.value.left.state).toBe('DOCKED')
    h.stop()
  })

  it('转换·点击开关：DOCKED → HIDDEN（want=false，轨宽 0）', () => {
    const h = createPanes(1800)
    h.toggleRight()
    expect(h.wantRight.value).toBe(false)
    expect(h.space.value.right).toEqual(solve('HIDDEN', false, 0))
    h.stop()
  })

  it('转换·点击开关：HIDDEN → 空间充足直接 DOCKED（不绕浮窗）', () => {
    const h = createPanes(1800)
    h.toggleRight()
    h.toggleRight() // K_after=1480 ≥ 1080 → 一次回 DOCKED
    expect(h.space.value.right.state).toBe('DOCKED')
    expect(h.floatOpen.value).toBe(false)
    h.stop()
  })

  it('转换·点击开关：HIDDEN → 空间不足一次直达 FLOATING(origin=HIDDEN)（双击 bug 回归）', async () => {
    const h = createPanes(1800)
    h.toggleRight() // HIDDEN
    await nextTick()
    setViewportWidth(1300) // K_after=680 < 1080
    await nextTick()
    h.toggleRight() // 一次点击：want=true + 重算后 !dockable → 直达浮窗
    expect(h.wantRight.value).toBe(true)
    expect(h.space.value.right.state).toBe('FLOATING')
    expect(h.floatOpen.value).toBe(true)
    h.stop()
  })

  it('转换·AUTO_HIDDEN → FLOATING(origin=AUTO_HIDDEN)（want 不动）；Esc → 回 AUTO_HIDDEN', async () => {
    const h = createPanes(1500)
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    h.toggleRight()
    expect(h.wantRight.value).toBe(true)
    expect(h.space.value.right.state).toBe('FLOATING')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    expect(h.floatOpen.value).toBe(false)
    h.stop()
  })

  it('转换·关浮窗回 origin：HIDDEN-origin 关浮窗 → want 回写 false', async () => {
    const h = createPanes(1800)
    h.toggleRight()
    await nextTick()
    setViewportWidth(1300)
    await nextTick()
    h.toggleRight() // FLOATING(origin=HIDDEN)
    h.closeFloats()
    expect(h.wantRight.value).toBe(false)
    expect(h.space.value.right.state).toBe('HIDDEN')
    h.stop()
  })

  it('转换·resize 解除压力：FLOATING 自动回 DOCKED（1700 达自动阈值，浮窗清除）', async () => {
    const h = createPanes(1300)
    h.toggleRight() // FLOATING
    setViewportWidth(1700)
    await nextTick()
    expect(h.space.value.right.state).toBe('DOCKED')
    expect(h.space.value.right.width).toBe(320)
    expect(h.floatOpen.value).toBe(false)
    h.stop()
  })

  it('转换·断档 desktop→one：浮窗关闭、want 保留', async () => {
    const h = createPanes(1300)
    h.toggleRight()
    expect(h.floatOpen.value).toBe(true)
    h.tier.value = 'one'
    await nextTick()
    expect(h.floatOpen.value).toBe(false)
    expect(h.wantRight.value).toBe(true)
    h.stop()
  })

  it('pin 交互：1500 浮窗态 pin → 立即 DOCKED（880 阈，watch 收浮窗）；unpin → K_after<1080 自动回浮窗', async () => {
    const h = createPanes(1500)
    expect(h.space.value.right.state).toBe('AUTO_HIDDEN')
    h.toggleRight() // FLOATING
    h.togglePin() // pin：K_after=880 ≥ 880 → dockable，watch 收浮窗落轨
    expect(h.pinnedRight.value).toBe(true)
    await nextTick()
    expect(h.space.value.right.state).toBe('DOCKED')
    expect(h.space.value.right.width).toBe(320)
    h.togglePin() // unpin：hist 复位重评估，880 < 1080 → 自动回浮窗（保可见）
    expect(h.pinnedRight.value).toBe(false)
    expect(h.space.value.right.state).toBe('FLOATING')
    expect(h.wantRight.value).toBe(true)
    h.stop()
  })

  it('pin 在宽屏 unpin：K_after≥1080 保持 DOCKED（不回浮窗）', async () => {
    const h = createPanes(1800)
    h.togglePin()
    expect(h.space.value.right.state).toBe('DOCKED')
    await nextTick()
    h.togglePin()
    expect(h.space.value.right.state).toBe('DOCKED')
    h.stop()
  })

  it('pin 持久化：预置 localStorage → pinnedRight 初值 true', () => {
    localStorage.setItem(PANE_PIN_STORAGE_KEY, 'true')
    const h = createPanes(1500)
    expect(h.pinnedRight.value).toBe(true)
    expect(h.space.value.right.state).toBe('DOCKED') // 1500 pin 阈 880 直接 dock
    h.stop()
  })

  it('作用域销毁：resize 监听随 scope.stop 移除，销毁后求值冻结', async () => {
    const h = createPanes(1800)
    expect(h.space.value.right.state).toBe('DOCKED')
    h.stop()
    setViewportWidth(800)
    expect(h.space.value.right.state).toBe('DOCKED') // vw 快照不再更新
  })
})

/* ------------------------------------------------------------------------- *
 * B4 拖拽调宽：userW 显式覆盖流体轨（dock 阈值 eff 耦合 + 分配覆盖 + 保护）
 * ------------------------------------------------------------------------- */

describe('B4 拖拽宽度（solvePaneSpace userW 耦合）', () => {
  /** 带用户宽度的收敛求解（双 want、无浮窗）。 */
  function convergeUW(
    vw: number,
    userLeftW: number | null,
    userRightW: number | null,
    hist: RailHist = FF,
    pinnedRight = false,
  ): PaneSpaceState {
    let h = hist
    for (let i = 0; i < 10; i++) {
      const s = solvePaneSpace(
        vw,
        'desktop',
        true,
        true,
        false,
        false,
        pinnedRight,
        h,
        userLeftW,
        userRightW,
      )
      if (s.histNext.left === h.left && s.histNext.right === h.right) return s
      h = s.histNext
    }
    throw new Error(`solvePaneSpace(${vw}) 未收敛（hist 振荡）`)
  }

  it('userLeftW=480 阈值耦合：dock@S−480≥720 → 1200；undock@S−480<640 → 1119（oracle 例）', () => {
    expect(convergeUW(1199, 480, null).left.state).toBe('AUTO_HIDDEN')
    const at1200 = convergeUW(1200, 480, null)
    expect(at1200.left.state).toBe('DOCKED')
    expect(at1200.left.width).toBe(480)
    expect(at1200.center).toBe(720) // 拖 480 的中栏预算恰 C_FLOOR
    expect(convergeUW(1120, 480, null, TT).left.state).toBe('DOCKED') // stay: 640
    expect(convergeUW(1119, 480, null, TT).left.state).toBe('AUTO_HIDDEN')
  })

  it('userRightW=640：K_after 封顶 860 < 880 → 1800 也无法 dock（几何事实：满拖须浮窗/隐藏）', () => {
    expect(convergeUW(1800, null, 640).right.state).toBe('AUTO_HIDDEN')
    expect(convergeUW(1800, null, 640, FF, true).right.state).toBe('AUTO_HIDDEN')
  })

  it('pin + userRightW=480@1800：K_after=1020 ≥ 880 → DOCKED w480', () => {
    const s = convergeUW(1800, null, 480, FF, true)
    expect(s.right.state).toBe('DOCKED')
    expect(s.right.width).toBe(480)
  })

  it('分配覆盖流体：定制宽直取（不吃余量），slack 归未定制侧；未定制仍走 R→L 生长', () => {
    // 左拖 360：L=360 覆盖；slack=1800−360−320−1080=40 全给右 → R=360
    const a = convergeUW(1800, 360, null)
    expect(a.left.width).toBe(360)
    expect(a.right.width).toBe(360)
    expect(a.center).toBe(1080)
    // 右拖 360：R=360 覆盖且不耗 slack → slack=60 全给左 → L=360
    const b = convergeUW(1800, null, 360)
    expect(b.right.width).toBe(360)
    expect(b.left.width).toBe(360)
    expect(b.center).toBe(1080)
    // pin 下右拖 480 覆盖流体 400（对照组：未拖 R=400、L=320）
    const c = convergeUW(1800, null, 480, FF, true)
    expect(c.right.width).toBe(480)
    expect(c.left.width).toBe(300) // slack=1800−300−480−1080<0 → 起步宽
    const d = convergeUW(1800, null, null, FF, true)
    expect(d.right.width).toBe(400)
    expect(d.left.width).toBe(320)
  })

  it('clamp：userLeftW 100→300 / 999→480；userRightW 100→320；null=未定制走流体', () => {
    expect(convergeUW(1800, 100, null).left.width).toBe(300)
    expect(convergeUW(1800, 999, null).left.width).toBe(480)
    expect(convergeUW(1800, null, 100).right.width).toBe(320)
    // 右满拖 640 无法 dock（几何事实，见上条）——上限 clamp 由
    // clampPaneWidth / loadPaneWidths 覆盖；此处验证拖 480（pin 阈内）
    expect(convergeUW(1800, null, 480, FF, true).right.width).toBe(480)
    expect(convergeUW(1800, null, null).left.width).toBe(320)
  })

  it('未定制侧 K 单调保持：userLeftW=480 升窗扫描，dock 跳变（1200）为唯一例外且 center≥640', () => {
    let prev = -Infinity
    let events = 0
    for (let v = 768; v <= 1800; v += 4) {
      const s = convergeUW(v, 480, null)
      const k = Math.min(s.center, C_CAP)
      const jumped = prev !== -Infinity && k + 1e-9 < prev
      if (jumped) {
        events += 1
        expect(s.left.occupiesRail).toBe(true) // 跳变只许发生在 dock 事件
        expect(s.center).toBeGreaterThanOrEqual(640)
      } else {
        expect(k).toBeGreaterThanOrEqual(prev - 1e-9)
      }
      prev = k
    }
    expect(events).toBeLessThanOrEqual(1)
  })

  it('C≥640 实时保护不变量：userW 网格 × vw 扫描（pin ×2），凡 DOCKED 组合 center 恒 ≥ 640', () => {
    for (let v = 768; v <= 1800; v += 16) {
      for (const uL of [null, 300, 480] as const) {
        for (const uR of [null, 320, 640] as const) {
          for (const pin of [false, true]) {
            const s = convergeUW(v, uL, uR, FF, pin)
            if (s.left.occupiesRail || s.right.occupiesRail) {
              expect(s.center).toBeGreaterThanOrEqual(640)
            }
          }
        }
      }
    }
  })
})

describe('B4 拖拽宽度持久化（pane-widths:v1）', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('默认 {null,null}；round-trip；坏值回 null；越界 clamp 回区间；缺字段 null；非 JSON 回退', () => {
    expect(loadPaneWidths()).toEqual({ left: null, right: null })
    savePaneWidths({ left: 360, right: 500 })
    expect(loadPaneWidths()).toEqual({ left: 360, right: 500 })
    localStorage.setItem(PANE_WIDTHS_STORAGE_KEY, '{"left":"x","right":true}')
    expect(loadPaneWidths()).toEqual({ left: null, right: null })
    localStorage.setItem(PANE_WIDTHS_STORAGE_KEY, '{"left":999,"right":10}')
    expect(loadPaneWidths()).toEqual({ left: 480, right: 320 })
    localStorage.setItem(PANE_WIDTHS_STORAGE_KEY, '{}')
    expect(loadPaneWidths()).toEqual({ left: null, right: null })
    localStorage.setItem(PANE_WIDTHS_STORAGE_KEY, 'not-json')
    expect(loadPaneWidths()).toEqual({ left: null, right: null })
  })

  it('clampPaneWidth：左 [300,480] / 右 [320,640]，四舍五入取整', () => {
    expect(clampPaneWidth('left', 0)).toBe(300)
    expect(clampPaneWidth('left', 999)).toBe(480)
    expect(clampPaneWidth('left', 355.6)).toBe(356)
    expect(clampPaneWidth('right', 0)).toBe(320)
    expect(clampPaneWidth('right', 999)).toBe(640)
    expect(clampPaneWidth('right', 511.4)).toBe(511)
  })
})

describe('B4 usePaneSpace 拖拽宽度集成', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('setPaneWidth：clamp + ref 即时生效 + up 时点持久化；null 复位回流体', async () => {
    const h = createPanes(1800)
    expect(h.userWidths.left.value).toBeNull()
    h.setPaneWidth('left', 360)
    await nextTick()
    expect(h.space.value.left.width).toBe(360)
    expect(JSON.parse(localStorage.getItem(PANE_WIDTHS_STORAGE_KEY) ?? '{}')).toEqual({
      left: 360,
      right: null,
    })
    h.setPaneWidth('left', 999) // clamp 到 480
    expect(h.space.value.left.width).toBe(480)
    h.setPaneWidth('left', null) // 复位：回流体
    await nextTick()
    expect(h.space.value.left.width).toBe(320)
    expect(JSON.parse(localStorage.getItem(PANE_WIDTHS_STORAGE_KEY) ?? '{}')).toEqual({
      left: null,
      right: null,
    })
    h.stop()
  })

  it('刷新恢复：预置 localStorage → setup 即得 userW 并参与求解（阈值耦合生效）', () => {
    localStorage.setItem(PANE_WIDTHS_STORAGE_KEY, '{"left":480,"right":null}')
    const h = createPanes(1800)
    expect(h.space.value.left.width).toBe(480)
    // 1300 下左轨迟滞带内（S−480=820 ≥ 640 stay）保持 DOCKED，非拖宽则 1300 dock 需 ≥720 也成立
    expect(h.space.value.left.state).toBe('DOCKED')
    h.stop()
  })
})

/* ------------------------------------------------------------------------- *
 * MainShell CSS 镜像同步契约（B2：变量驱动统一 desktop 模板）
 * ------------------------------------------------------------------------- */

describe('MainShell CSS 镜像同步契约', () => {
  it('轨道宽由求解结果 inline 注入（--shell-left-w / --shell-right-w / 浮窗宽常量）', () => {
    expect(mainShellSource).toContain(`'--shell-left-w'`)
    expect(mainShellSource).toContain(`'--shell-right-w'`)
    expect(mainShellSource).toContain(`L_MAX}px`)
    expect(mainShellSource).toContain(`R_MAX}px`)
  })

  it('B2 统一模板：desktop 三轨变量驱动（0px 兜底即轨道释放），one 单列', () => {
    expect(mainShellSource).toMatch(
      /\.shell--desktop\)\s*\{[^}]*grid-template-columns:\s*var\(--shell-left-w,\s*0px\)\s+minmax\(0,\s*1fr\)\s+var\(--shell-right-w,\s*0px\)/,
    )
    expect(mainShellSource).toMatch(/\.shell--one\)\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  })

  it('旧机制清除：无 three/two 模板区分、无 no-* 模板覆写、无 release-*', () => {
    expect(mainShellSource).not.toMatch(/shell--three/)
    expect(mainShellSource).not.toMatch(/shell--two/)
    expect(mainShellSource).not.toMatch(/shell--release-(?:left|right)/)
    expect(mainShellSource).not.toMatch(/no-(?:left|right)[^{]*\{[^}]*grid-template-columns/)
  })

  it('列位与收起：desktop 左1/中2/右3；is-collapsed display:none；center min-width:0', () => {
    expect(mainShellSource).toMatch(/\.shell--desktop \.shell__left\)\s*\{[^}]*grid-column:\s*1/)
    expect(mainShellSource).toMatch(/\.shell--desktop \.shell__center\)\s*\{[^}]*grid-column:\s*2/)
    expect(mainShellSource).toMatch(/\.shell--desktop \.shell__right\)\s*\{[^}]*grid-column:\s*3/)
    expect(mainShellSource).toMatch(/\.shell--desktop \.shell__left\.is-collapsed[^{]*\{[^}]*display:\s*none/)
    expect(mainShellSource).toMatch(/\.shell--desktop \.shell__right\.is-collapsed[^{]*\{[^}]*display:\s*none/)
    expect(mainShellSource).toMatch(/\.shell__center\)\s*\{[\s\S]*?min-width:\s*0[\s\S]*?overflow-x:\s*hidden/)
  })
})
