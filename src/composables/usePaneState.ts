/**
 * usePaneState：侧栏轨道状态机（B1 状态机批 → B2 几何批流体轨）。
 *
 * 设计哲学（用户签字确认）：折叠/隐藏即释放轨道，中栏在剩余工作区内扩张居中。
 * 每栏独立 DESKTOP 状态机：
 *
 *   DOCKED      占轨可见（唯一占轨态）
 *   HIDDEN      用户隐藏（want=false，localStorage 持久化），不占轨
 *   AUTO_HIDDEN 压力卸载（want 不变），不占轨；压力解除自动回归 DOCKED
 *   FLOATING    浮窗 + scrim，不占轨；记录 origin ∈ {HIDDEN, AUTO_HIDDEN}，
 *               关闭（再点开关 / scrim 点击 / Esc）回 origin 态
 *   DRAWER      one 档抽屉（MOBILE，状态机不适用，由 workspace pane controller 管理开合）
 *
 * B2 几何（吃余量流体轨，tier 合并 'desktop'）：
 * - S = min(vw, SHELL_MAX_WIDTH)；dock 阈值由常量派生（迟滞，K 口径）：
 *   左轨  dock@ S−L_MIN ≥ C_FLOOR(720)   / undock@ S−L_MIN < C_FLOOR−80(640)
 *   右轨  K_after = S − 左轨(L_MIN 若 dock) − R_MIN
 *         dock@ K_after ≥ (pinned ? C_COMFORT(880) : C_CAP(1080))
 *         undock@ K_after < C_COMFORT−80(800)
 * - 宽度分配（仅 DOCKED 栏，优先级从高到低）：中栏下限 C_FLOOR > dock 最小宽
 *   (L_MIN/R_MIN) > 中栏帽 K ≤ C_CAP > R 先生长 min(R_GROW, slack) > L 后生长
 *   min(L_GROW, 余 slack) > 剩余作 gutter；slack = S − 储备 − C_CAP（<0 取 0），
 *   储备 = 在位（want）轨道的最小宽。核心不变量：K(V) = min(C(V), C_CAP) 单调
 *   不减——轨道只在 K 达帽后吃余量生长。
 * - pinnedR（右栏 pin）：仅修改右轨 dock 迟滞的进入阈值（1080→880），
 *   不引入新状态；localStorage 独立持久化。
 *
 * 求解器为 (vw, tier, want, floated, pinned, hist) 纯映射：hist = 上一帧 dock
 * 布尔快照（watch 求解输出时写入 ref，不持久化、刷新按当前视口重算）。
 * 纯函数内无边沿触发副作用、无 setTimeout；迟滞方向仅由 hist 参数显式决定。
 */
import { computed, onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  C_CAP,
  C_COMFORT,
  C_FLOOR,
  L_DRAG_MAX,
  L_GROW,
  L_MAX,
  L_MIN,
  R_DRAG_MAX,
  R_GROW,
  R_MAX,
  R_MIN,
  SHELL_MAX_WIDTH,
} from './shellConstants'

/** 左轨迟滞 stay 侧阈值：C_FLOOR − 80 = 640（已 dock 者在此之上保持）。 */
const LEFT_STAY = C_FLOOR - 80
/** 右轨迟滞 stay 侧阈值：C_COMFORT − 80 = 800（已 dock 者在此之上保持）。
 *  设计出处（B6 🔴2 裁决）：oracle E 带 1420–1499 + C_COMFORT 口径——停靠中
 *  栏仍有 800（C_COMFORT−80）舒适宽度即保持，宽屏优先信息密度；不采纳按
 *  C_CAP−80 推导的 1620（那是「回到满帽才保持」，会把 E 带抬得过宽）。 */
const RIGHT_STAY = C_COMFORT - 80

/** 断档（useBreakpoint 语义，B2 合并）：desktop≥768 / one<768。 */
export type RailTier = 'desktop' | 'one'

/** DESKTOP 档单栏状态（归一化枚举，取代散落布尔量的非法组合路径）。 */
export type DesktopPaneState = 'DOCKED' | 'HIDDEN' | 'AUTO_HIDDEN' | 'FLOATING'

/** one 档抽屉态：状态机不适用，仅作归一化占位。 */
export type PaneState = DesktopPaneState | 'DRAWER'

/** 浮窗来源：关闭时回对应态。 */
export type FloatOrigin = 'HIDDEN' | 'AUTO_HIDDEN'

/** 上一帧 dock 布尔快照（迟滞参数，不持久化）。 */
export interface RailHist {
  left: boolean
  right: boolean
}

/** 单栏求解输出。dockable 与浮窗无关：压力解除判定「能否常驻」。 */
export interface PaneSolve {
  state: PaneState
  /** 当前视口/压力下轨道能否常驻（不含 floating）。 */
  dockable: boolean
  /** 是否占轨（=== state === 'DOCKED'）。HIDDEN/AUTO_HIDDEN/FLOATING 均释放轨道。 */
  occupiesRail: boolean
  /** 分配轨宽（px）：DOCKED 时为 [L_MIN,L_MAX]/[R_MIN,R_MAX] 流体值，其余态恒 0。 */
  width: number
}

export interface PaneSpaceState {
  left: PaneSolve
  right: PaneSolve
  /**
   * 中栏内容列宽（px）：S − 左右 DOCKED 轨宽之和。内容列实际渲染宽
   * K = min(center, C_CAP)（ChatView measure 列 min(100%, --chat-measure)）。
   */
  center: number
  /**
   * 下一帧 hist 建议值：DESKTOP 档取 occupiesRail；one 档取 want——
   * 断档往返时按「假想 dock」计，避免无意义的恢复阈值抬高。
   */
  histNext: RailHist
}

/** want 偏好持久化结构（localStorage，与未来拖拽宽度分开存储）。 */
export interface PaneWant {
  left: boolean
  right: boolean
}

/** 版本前缀 key：want 语义变更时升版本作废旧存储。 */
export const PANE_WANT_STORAGE_KEY = 'oc-webui:pane-want:v1'

/** 右栏 pin 持久化 key（独立于 want，坏值回退 false）。 */
export const PANE_PIN_STORAGE_KEY = 'oc-webui:pane-pin:v1'

/** 用户拖宽持久化 key（B4，独立于 want/pin；null=未定制走流体）。 */
export const PANE_WIDTHS_STORAGE_KEY = 'oc-webui:pane-widths:v1'

/** 拖宽 clamp：左 [L_MIN, L_DRAG_MAX] / 右 [R_MIN, R_DRAG_MAX]，四舍五入取整。 */
export function clampPaneWidth(side: 'left' | 'right', w: number): number {
  const lo = side === 'left' ? L_MIN : R_MIN
  const hi = side === 'left' ? L_DRAG_MAX : R_DRAG_MAX
  return Math.round(Math.min(hi, Math.max(lo, w)))
}

/**
 * solvePaneSpace：侧栏轨道状态与流体轨宽纯映射。
 *
 * 状态归约（优先级从高到低）：floated → FLOATING；!want → HIDDEN；
 * !dockable → AUTO_HIDDEN；否则 DOCKED。
 *
 * B4 拖宽（userW）：非 null 的显式宽覆盖流体生长——参与 dock 迟滞判定
 * （eff 口径：L_eff=userW??L_MIN，拖 480 后左轨 dock 阈值耦合为 S−480 ≥
 * C_FLOOR=1200 / undock S−480 ≥ 640=1120）、参与 slack 储备与右轨 K_after；
 * DOCKED 时 width=clamp(userW)（不再吃余量）。实时保护：实际中栏
 * C=S−Σwidth ≥ LEFT_STAY(640)，破线卸载拖宽栏（右先），want 保留。
 */
export function solvePaneSpace(
  vw: number,
  tier: RailTier,
  wantLeft: boolean,
  wantRight: boolean,
  floatedLeft: boolean,
  floatedRight: boolean,
  pinnedRight: boolean,
  hist: RailHist,
  userLeftW: number | null = null,
  userRightW: number | null = null,
): PaneSpaceState {
  const shellW = Math.min(vw, SHELL_MAX_WIDTH)

  if (tier === 'one') {
    // one 档双侧抽屉：状态机不适用；histNext 记 want（假想 dock）。
    return {
      left: { state: 'DRAWER', dockable: wantLeft, occupiesRail: false, width: 0 },
      right: { state: 'DRAWER', dockable: wantRight, occupiesRail: false, width: 0 },
      center: shellW,
      histNext: { left: wantLeft, right: wantRight },
    }
  }

  // ---- 驻留判定（迟滞，K 口径；B4：eff = 用户拖宽 ?? 最小宽）----
  const lEff = userLeftW !== null ? clampPaneWidth('left', userLeftW) : L_MIN
  const rEff = userRightW !== null ? clampPaneWidth('right', userRightW) : R_MIN
  let leftDockable =
    wantLeft && (hist.left ? shellW - lEff >= LEFT_STAY : shellW - lEff >= C_FLOOR)
  const leftBase = leftDockable ? lEff : 0
  const kAfterRight = shellW - leftBase - rEff
  const rightRestore = pinnedRight ? C_COMFORT : C_CAP
  let rightDockable =
    wantRight && (hist.right ? kAfterRight >= RIGHT_STAY : kAfterRight >= rightRestore)

  let leftState: DesktopPaneState = floatedLeft
    ? 'FLOATING'
    : !wantLeft
      ? 'HIDDEN'
      : leftDockable
        ? 'DOCKED'
        : 'AUTO_HIDDEN'
  let rightState: DesktopPaneState = floatedRight
    ? 'FLOATING'
    : !wantRight
      ? 'HIDDEN'
      : rightDockable
        ? 'DOCKED'
        : 'AUTO_HIDDEN'
  let leftDocked = leftState === 'DOCKED'
  let rightDocked = rightState === 'DOCKED'

  // ---- 流体轨宽分配（仅 DOCKED 栏）----
  // 储备口径：want 的轨道按其 eff 宽参与 slack 储备（拖宽抑制未定制侧生长，
  // 与 dock 判定一致）；HIDDEN 不预留。
  const lReserve = wantLeft ? lEff : 0
  const rReserve = wantRight ? rEff : 0
  let slack = Math.max(0, shellW - lReserve - rReserve - C_CAP)
  let rightWidth = 0
  let leftWidth = 0
  if (rightDocked) {
    if (userRightW !== null) {
      rightWidth = rEff // 显式覆盖：不吃余量
    } else {
      rightWidth = Math.min(R_MAX, R_MIN + Math.min(R_GROW, slack))
      slack -= rightWidth - R_MIN
    }
  }
  if (leftDocked) {
    leftWidth = userLeftW !== null ? lEff : Math.min(L_MAX, L_MIN + Math.min(L_GROW, slack))
  }

  // ---- B4 实时保护（防御性不变量）：C = S − Σwidth ≥ LEFT_STAY ----
  // 破线时卸载拖宽栏（右先，卸载次序与生长次序对称），want 保留（压力卸载
  // 语义）。当前常量几何下迟滞判定已保证 C ≥ LEFT_STAY（左 stay C=S−L_eff、
  // 右 stay C=K_after ≥ 800），守卫防御未来常量漂移/组合漏洞。
  let centerNow = shellW - leftWidth - rightWidth
  if (centerNow < LEFT_STAY && userRightW !== null && rightDocked) {
    centerNow += rightWidth
    rightState = 'AUTO_HIDDEN'
    rightDockable = false
    rightDocked = false
    rightWidth = 0
  }
  if (centerNow < LEFT_STAY && userLeftW !== null && leftDocked) {
    centerNow += leftWidth
    leftState = 'AUTO_HIDDEN'
    leftDockable = false
    leftDocked = false
    leftWidth = 0
  }

  return {
    left: { state: leftState, dockable: leftDockable, occupiesRail: leftDocked, width: leftWidth },
    right: {
      state: rightState,
      dockable: rightDockable,
      occupiesRail: rightDocked,
      width: rightWidth,
    },
    center: shellW - leftWidth - rightWidth,
    histNext: { left: leftDocked, right: rightDocked },
  }
}

/* ------------------------------------------------------------------------- *
 * want 持久化
 * ------------------------------------------------------------------------- */

/** 读取 want 偏好；无存储/坏值字段级回退 true。 */
export function loadPaneWant(): PaneWant {
  const fallback: PaneWant = { left: true, right: true }
  if (typeof localStorage === 'undefined') return { ...fallback }
  try {
    const raw = localStorage.getItem(PANE_WANT_STORAGE_KEY)
    if (raw === null) return { ...fallback }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return { ...fallback }
    const rec = parsed as Record<string, unknown>
    return {
      left: typeof rec['left'] === 'boolean' ? rec['left'] : fallback.left,
      right: typeof rec['right'] === 'boolean' ? rec['right'] : fallback.right,
    }
  } catch {
    return { ...fallback }
  }
}

/** 写入 want 偏好（workspace pane controller 在 want ref 变化时调用）。 */
export function savePaneWant(want: PaneWant): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(PANE_WANT_STORAGE_KEY, JSON.stringify(want))
  } catch {
    // 隐私模式/配额：静默放弃持久化（内存态不受影响）
  }
}

/** 读取右栏 pin；无存储/坏值回退 false。 */
export function loadPanePin(): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    return localStorage.getItem(PANE_PIN_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

/** 写入右栏 pin。 */
export function savePanePin(pinned: boolean): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(PANE_PIN_STORAGE_KEY, String(pinned))
  } catch {
    // 静默放弃持久化
  }
}

/** 用户拖宽结构（B4）：null = 未定制（走流体生长）。 */
export interface PaneWidths {
  left: number | null
  right: number | null
}

/** 读取拖宽偏好：越界 clamp 回区间；坏值/缺字段/非 JSON 回 null；SSR 防御。 */
export function loadPaneWidths(): PaneWidths {
  const fallback: PaneWidths = { left: null, right: null }
  if (typeof localStorage === 'undefined') return { ...fallback }
  try {
    const raw = localStorage.getItem(PANE_WIDTHS_STORAGE_KEY)
    if (raw === null) return { ...fallback }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return { ...fallback }
    const rec = parsed as Record<string, unknown>
    const read = (v: unknown, side: 'left' | 'right'): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? clampPaneWidth(side, v) : null
    return { left: read(rec['left'], 'left'), right: read(rec['right'], 'right') }
  } catch {
    return { ...fallback }
  }
}

/** 写入拖宽偏好（setPaneWidth 提交时调用；null 同样落盘表达「复位」）。 */
export function savePaneWidths(widths: PaneWidths): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(PANE_WIDTHS_STORAGE_KEY, JSON.stringify(widths))
  } catch {
    // 隐私模式/配额：静默放弃持久化（内存态不受影响）
  }
}

/* ------------------------------------------------------------------------- *
 * 响应式封装
 * ------------------------------------------------------------------------- */

export interface UsePaneSpace {
  /** 求解输出（随 vw/tier/want/floated/pinned/hist 响应式重算）。 */
  space: ComputedRef<PaneSpaceState>
  /** 点击开关（转换表：DOCKED→HIDDEN；HIDDEN→dockable?DOCKED:FLOATING(origin=HIDDEN)；
   * AUTO_HIDDEN→FLOATING(origin=AUTO_HIDDEN)；FLOATING→回 origin）。one 档不适用
   * （workspace pane controller 直接管理紧凑布局抽屉）。 */
  toggleLeft(): void
  toggleRight(): void
  /** 右栏 pin 开关：true→立即按 880 阈求 dock（浮窗由 watch 收起）；
   * false→hist 复位重评估，K_after < C_CAP 时自动回浮窗（保可见）。 */
  togglePin(): void
  /** 关闭全部浮窗，各回 origin 态（scrim 点击 / Esc / 断档迁移）。 */
  closeFloats(): void
  /** 任一浮窗开着（scrim 可见性）。 */
  floatOpen: ComputedRef<boolean>
  /** 右栏 pin（localStorage 持久化，WorkspaceView 透传给 RightPane 按钮）。 */
  pinnedRight: Ref<boolean>
  /**
   * B4 用户拖宽（null=未定制走流体）。拖拽 pointermove 期间可直接写 ref
   * （跟手、不落盘），pointerup/键盘/双击复位经 setPaneWidth 提交持久化。
   */
  userWidths: { left: Ref<number | null>; right: Ref<number | null> }
  /** 提交拖宽（clamp + 持久化）；传 null = 复位回流体分配。 */
  setPaneWidth(side: 'left' | 'right', w: number | null): void
}

/**
 * usePaneSpace：DESKTOP 侧栏状态机的响应式封装。
 *
 * 内部状态：vw 快照（resize 监听）、hist 迟滞快照、双侧 floated/origin、
 * 右栏 pinned。watch(space) 做两件事（均收敛映射，无边沿副作用/无 setTimeout）：
 * 1. 写入 hist = histNext（值比较守卫防反馈环）；
 * 2. 压力解除（dockable=true）时自动收浮窗 → FLOATING 回 DOCKED。
 * 断档 DESKTOP→MOBILE（tier→one）关闭浮窗，want 保留。
 */
export function usePaneSpace(
  tier: Readonly<Ref<RailTier>>,
  wantLeft: Readonly<Ref<boolean>>,
  wantRight: Readonly<Ref<boolean>>,
): UsePaneSpace {
  const canListen = typeof window !== 'undefined'
  const vw = ref(canListen ? window.innerWidth : SHELL_MAX_WIDTH)
  // hist 初值 FF：刷新按当前视口「新鲜评估」（升窗路径语义）——B2 分档表
  // F/G 带由此成立（如 1500 开局右栏 AUTO_HIDDEN，仅 pin 时 dock）。
  const hist = ref<RailHist>({ left: false, right: false })
  const floated = ref<{ left: boolean; right: boolean }>({ left: false, right: false })
  const origin = ref<{ left: FloatOrigin | null; right: FloatOrigin | null }>({
    left: null,
    right: null,
  })
  const pinnedRight = ref(loadPanePin())
  // B4 拖宽：内存 ref 即时参与求解（load 一次），持久化只发生在 setPaneWidth
  const initialWidths = loadPaneWidths()
  const userWidths = {
    left: ref<number | null>(initialWidths.left),
    right: ref<number | null>(initialWidths.right),
  }

  if (canListen) {
    const onResize = (): void => {
      vw.value = window.innerWidth
    }
    const onKeydown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeFloats()
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('keydown', onKeydown)
    onScopeDispose(() => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('keydown', onKeydown)
    })
  }

  const space = computed(() =>
    solvePaneSpace(
      vw.value,
      tier.value,
      wantLeft.value,
      wantRight.value,
      floated.value.left,
      floated.value.right,
      pinnedRight.value,
      hist.value,
      userWidths.left.value,
      userWidths.right.value,
    ),
  )

  // 迟滞快照写入 + 压力解除自动收浮窗。immediate：首帧即播种 hist（FF 初值
  // → dock 后 histNext=true），stay 侧阈值自第二帧起生效；值比较守卫防反馈环。
  watch(
    space,
    (s) => {
      if (hist.value.left !== s.histNext.left || hist.value.right !== s.histNext.right) {
        hist.value = { ...s.histNext }
      }
      if (s.left.dockable && floated.value.left) {
        floated.value.left = false
        origin.value.left = null
      }
      if (s.right.dockable && floated.value.right) {
        floated.value.right = false
        origin.value.right = null
      }
    },
    { immediate: true },
  )

  // 断档 DESKTOP→MOBILE：浮窗关、want 保留（抽屉开合由 workspace pane controller 管理）
  watch(tier, (t) => {
    if (t === 'one') {
      floated.value = { left: false, right: false }
      origin.value = { left: null, right: null }
    }
  })

  /** 关闭单侧浮窗，回 origin 态。 */
  function closeFloat(side: 'left' | 'right'): void {
    if (!floated.value[side]) return
    floated.value[side] = false
    if (origin.value[side] === 'HIDDEN') {
      // origin=HIDDEN：回 HIDDEN 态（want 回写 false）
      if (side === 'left') (wantLeft as Ref<boolean>).value = false
      else (wantRight as Ref<boolean>).value = false
    }
    origin.value[side] = null
  }

  function toggleSide(side: 'left' | 'right'): void {
    const s = space.value[side]
    const wantRef = (side === 'left' ? wantLeft : wantRight) as Ref<boolean>
    if (s.state === 'FLOATING') {
      closeFloat(side)
      return
    }
    if (s.state === 'DOCKED') {
      wantRef.value = false // → HIDDEN，轨道即释放
      return
    }
    if (s.state === 'HIDDEN') {
      // 一次直达（修双击 bug）：先写 want，再用重算后的 dockable 判定——
      // 能常驻直接 DOCKED，否则浮窗（origin=HIDDEN）。
      wantRef.value = true
      if (!space.value[side].dockable) {
        floated.value[side] = true
        origin.value[side] = 'HIDDEN'
      }
      return
    }
    // AUTO_HIDDEN / DRAWER 兜底：AUTO_HIDDEN → FLOATING（不动 want）
    if (s.state === 'AUTO_HIDDEN') {
      floated.value[side] = true
      origin.value[side] = 'AUTO_HIDDEN'
    }
  }

  function toggleLeft(): void {
    toggleSide('left')
  }

  function toggleRight(): void {
    toggleSide('right')
  }

  function togglePin(): void {
    if (!pinnedRight.value) {
      pinnedRight.value = true
      savePanePin(true)
      // dock（K_after ≥ C_COMFORT）由 watch(space) 收浮窗达成 → FLOATING 回 DOCKED
      return
    }
    pinnedRight.value = false
    savePanePin(false)
    // unpin：hist 复位后按自动阈值（C_CAP）重评估；不可 dock 时自动回浮窗
    // （保可见）。迟滞 stay=RIGHT_STAY(800) 兜底防往复。
    if (tier.value !== 'one' && space.value.right.state === 'DOCKED') {
      hist.value = { ...hist.value, right: false }
      if (!space.value.right.dockable) {
        floated.value.right = true
        origin.value.right = 'AUTO_HIDDEN'
      }
    }
  }

  function closeFloats(): void {
    closeFloat('left')
    closeFloat('right')
  }

  /** B4：提交拖宽（clamp + 持久化）；null = 复位。move 期间直接写 ref 不落盘。 */
  function setPaneWidth(side: 'left' | 'right', w: number | null): void {
    userWidths[side].value = w === null ? null : clampPaneWidth(side, w)
    savePaneWidths({ left: userWidths.left.value, right: userWidths.right.value })
  }

  const floatOpen = computed(
    () => space.value.left.state === 'FLOATING' || space.value.right.state === 'FLOATING',
  )

  return {
    space,
    toggleLeft,
    toggleRight,
    togglePin,
    setPaneWidth,
    closeFloats,
    floatOpen,
    pinnedRight,
    userWidths,
  }
}
