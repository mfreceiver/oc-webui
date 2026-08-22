/**
 * usePaneState：侧栏轨道状态机（B1 状态机批）。
 *
 * 设计哲学（用户签字确认）：放弃「对称空轨锁定屏幕中心」——折叠/隐藏即释放轨道，
 * 中栏在剩余工作区内扩张居中。每栏独立 DESKTOP 状态机：
 *
 *   DOCKED      占轨可见（唯一占轨态）
 *   HIDDEN      用户隐藏（want=false，localStorage 持久化），不占轨
 *   AUTO_HIDDEN 压力卸载（want 不变），不占轨；压力解除自动回归 DOCKED
 *   FLOATING    浮窗 + scrim，不占轨；记录 origin ∈ {HIDDEN, AUTO_HIDDEN}，
 *               关闭（再点开关 / scrim 点击 / Esc）回 origin 态
 *   DRAWER      one 档抽屉（MOBILE，状态机不适用，由 useDrawerState 管理开合）
 *
 * 迟滞（本批过渡值，几何不变）：auto-hide 阈值维持 centerReserved < CENTER_PRESSURE(720)；
 * 恢复阈值 centerReserved ≥ CENTER_RESTORE(800)，Δ80 防往复。
 *
 * 求解器为 (S, want, hist) 纯映射：hist = 上一帧 dock 布尔快照（watch 求解输出时
 * 写入 ref，不持久化、刷新按当前视口重算）。纯函数内无边沿触发副作用、无
 * setTimeout；迟滞方向仅由 hist 参数显式决定——上一帧 dock 用 720 侧（够窄才卸载），
 * 上一帧非 dock 用 800 侧（够宽才恢复）。
 */
import { computed, onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  CENTER_PRESSURE,
  CENTER_RESTORE,
  RAIL_THREE,
  SHELL_MAX_WIDTH,
  railTwoWidth,
} from './shellConstants'

/** 断档（useBreakpoint 语义）：one<768 / two≥768 / three≥1280。 */
export type RailTier = 'three' | 'two' | 'one'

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
}

export interface PaneSpaceState {
  left: PaneSolve
  right: PaneSolve
  /**
   * 下一帧 hist 建议值：DESKTOP 档取 occupiesRail；one 档与 two 档右栏（不在轨道
   * 内）取 want——断档往返时按「假想 dock」计，避免无意义的恢复阈值抬高。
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

/**
 * solvePaneSpace：侧栏轨道状态纯映射。
 *
 * 几何（与 B0 现状一致）：
 * - shellW = min(vw, SHELL_MAX_WIDTH)
 * - 左轨宽：three 档 RAIL_THREE(400)；two 档 clamp(280, 30vw, 320)
 * - 右轨仅 three 档存在；two 档右栏抽屉化恒不占轨；one 档双侧抽屉
 * - 右轨压力量 centerReserved = shellW − 左轨 − 右轨（双侧占轨假设）
 * - 左轨压力量 centerAfterRight = 右轨实际占轨后的剩余（V − r）
 *
 * 状态归约（优先级从高到低）：floated → FLOATING；!want → HIDDEN；
 * !dockable → AUTO_HIDDEN；否则 DOCKED。
 */
export function solvePaneSpace(
  vw: number,
  tier: RailTier,
  wantLeft: boolean,
  wantRight: boolean,
  floatedLeft: boolean,
  floatedRight: boolean,
  hist: RailHist,
): PaneSpaceState {
  if (tier === 'one') {
    // one 档双侧抽屉：状态机不适用；histNext 记 want（假想 dock）。
    return {
      left: { state: 'DRAWER', dockable: wantLeft, occupiesRail: false },
      right: { state: 'DRAWER', dockable: wantRight, occupiesRail: false },
      histNext: { left: wantLeft, right: wantRight },
    }
  }

  const shellW = Math.min(vw, SHELL_MAX_WIDTH)
  const railLeft = tier === 'three' ? RAIL_THREE : railTwoWidth(vw)

  // ---- 右轨（仅 three 档）----
  const centerReserved = shellW - railLeft - (tier === 'three' ? RAIL_THREE : 0)
  const rightDockable =
    tier === 'three' &&
    wantRight &&
    (hist.right ? centerReserved >= CENTER_PRESSURE : centerReserved >= CENTER_RESTORE)
  const rightState: DesktopPaneState = floatedRight
    ? 'FLOATING'
    : !wantRight
      ? 'HIDDEN'
      : rightDockable
        ? 'DOCKED'
        : 'AUTO_HIDDEN'
  const rightOccupies = rightState === 'DOCKED'
  const right: PaneSolve =
    tier === 'three'
      ? { state: rightState, dockable: rightDockable, occupiesRail: rightOccupies }
      : { state: 'HIDDEN', dockable: false, occupiesRail: false }

  // ---- 左轨（three/two；压力量 = 右轨实际占轨后的剩余工作区）----
  const centerAfterRight = rightOccupies ? centerReserved : shellW - railLeft
  const leftDockable =
    wantLeft && (hist.left ? centerAfterRight >= CENTER_PRESSURE : centerAfterRight >= CENTER_RESTORE)
  const leftState: DesktopPaneState = floatedLeft
    ? 'FLOATING'
    : !wantLeft
      ? 'HIDDEN'
      : leftDockable
        ? 'DOCKED'
        : 'AUTO_HIDDEN'
  const leftOccupies = leftState === 'DOCKED'

  return {
    left: { state: leftState, dockable: leftDockable, occupiesRail: leftOccupies },
    right,
    histNext: { left: leftOccupies, right: tier === 'three' ? rightOccupies : wantRight },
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

/** 写入 want 偏好（MainShell 在 want ref 变化时调用）。 */
export function savePaneWant(want: PaneWant): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(PANE_WANT_STORAGE_KEY, JSON.stringify(want))
  } catch {
    // 隐私模式/配额：静默放弃持久化（内存态不受影响）
  }
}

/* ------------------------------------------------------------------------- *
 * 响应式封装
 * ------------------------------------------------------------------------- */

export interface UsePaneSpace {
  /** 求解输出（随 vw/tier/want/floated/hist 响应式重算）。 */
  space: ComputedRef<PaneSpaceState>
  /** 点击开关（转换表：DOCKED→HIDDEN；HIDDEN→dockable?DOCKED:FLOATING(origin=HIDDEN)；
   * AUTO_HIDDEN→FLOATING(origin=AUTO_HIDDEN)；FLOATING→回 origin）。one 档不适用
   * （MainShell 路由到 useDrawerState）。 */
  toggleLeft(): void
  toggleRight(): void
  /** 关闭全部浮窗，各回 origin 态（scrim 点击 / Esc / 断档迁移）。 */
  closeFloats(): void
  /** 任一浮窗开着（scrim 可见性）。 */
  floatOpen: ComputedRef<boolean>
}

/**
 * usePaneSpace：DESKTOP 侧栏状态机的响应式封装。
 *
 * 内部状态：vw 快照（resize 监听）、hist 迟滞快照、双侧 floated/origin。
 * watch(space) 做两件事（均收敛映射，无边沿副作用/无 setTimeout）：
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
  const hist = ref<RailHist>({ left: true, right: true }) // 初值按 dock 假定（刷新按当前视口重算）
  const floated = ref<{ left: boolean; right: boolean }>({ left: false, right: false })
  const origin = ref<{ left: FloatOrigin | null; right: FloatOrigin | null }>({
    left: null,
    right: null,
  })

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
      hist.value,
    ),
  )

  // 迟滞快照写入 + 压力解除自动收浮窗（值比较守卫：hist 写入仅在实际变化时触发重算）
  watch(space, (s) => {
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
  })

  // 断档 DESKTOP→MOBILE：浮窗关、want 保留（抽屉开合由 MainShell 的 layout watch 管理）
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
    const want = side === 'left' ? wantLeft : wantRight
    const wantRef = want as Ref<boolean>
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

  function closeFloats(): void {
    closeFloat('left')
    closeFloat('right')
  }

  const floatOpen = computed(() => space.value.left.state === 'FLOATING' || space.value.right.state === 'FLOATING')

  return { space, toggleLeft, toggleRight, closeFloats, floatOpen }
}
