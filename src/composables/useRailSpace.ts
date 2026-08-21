import { computed, onScopeDispose, ref, type ComputedRef, type Ref } from 'vue'

/**
 * 中栏空间自适应（useRailSpace）：视口压力下按「右轨 → 左轨」顺序折叠侧栏轨道，
 * 把释放的空间让渡给中栏聊天列。
 *
 * 语义（与 MainShell CSS 镜像，改轨道宽须双侧同步）：
 *   - three 档左右轨恒 400px（--shell-three-rail）；two 档左轨 clamp(280px,30vw,320px)
 *     （--shell-two-rail），右轨是 fixed 抽屉但网格第三轨恒空置保留（对称）。
 *   - shell 整体 width: min(100%, 1800px)——solve 以 shellW = min(vw, 1800) 计。
 *   - centerReserved（双侧轨道保留时的中栏宽）< CENTER_PRESSURE 即触发右轨释放；
 *     释放后仍不足则左轨同样让渡（release-left ⇒ release-right，见 solve 推导）。
 *   - 因空间不足被自动折叠（auto）的侧栏不写用户偏好，用户点击展开时由
 *     MainShell 以临时浮窗（shell__left--float / shell__right--float）提供。
 */
export const CENTER_PRESSURE = 720
export const RAIL_THREE = 400
export const TWO_RAIL_MIN = 280
export const TWO_RAIL_MAX = 320
export const TWO_RAIL_VW = 0.3

/** MainShell `:deep(.shell)` 的 width: min(100%, 1800px)。 */
const SHELL_MAX_WIDTH = 1800

export type RailTier = 'three' | 'two' | 'one'

/** two 档左轨宽：镜像 CSS clamp(280px, 30vw, 320px)。 */
export function railTwoWidth(vw: number): number {
  return Math.min(TWO_RAIL_MAX, Math.max(TWO_RAIL_MIN, vw * TWO_RAIL_VW))
}

export interface RailSpaceState {
  /** 左轨被空间压力自动折叠（浮窗可临时展开；非用户偏好）。 */
  leftAuto: boolean
  /** 右轨被空间压力自动折叠（仅 three 档；two 档右栏本是抽屉）。 */
  rightAuto: boolean
  /** 左轨空间让渡给中栏（shell--release-left：单列网格）。 */
  releaseLeft: boolean
  /** 右轨空间让渡给中栏（shell--release-right：去第三轨）。 */
  releaseRight: boolean
}

/**
 * 纯函数求解（无记忆）：给定视口宽、档位与双侧「想要常驻」意图，得出轨道
 * 折叠/让渡状态。releaseLeft 蕴含 releaseRight（左轨只在右轨释放后仍不足时让渡）。
 */
export function solveRailSpace(
  vw: number,
  tier: RailTier,
  wantLeft: boolean,
  wantRight: boolean,
): RailSpaceState {
  if (tier === 'one') {
    return { leftAuto: false, rightAuto: false, releaseLeft: false, releaseRight: false }
  }
  const shellW = Math.min(vw, SHELL_MAX_WIDTH)
  const rail = tier === 'three' ? RAIL_THREE : railTwoWidth(vw)
  const centerReserved = shellW - rail * 2
  // 右轨先降级：three 档常驻右栏在压力下自动折叠（rightAuto）。
  const rightAuto = tier === 'three' && wantRight && centerReserved < CENTER_PRESSURE
  // two 档右栏本是抽屉（非轨道），恒视为 hidden。
  const rightHidden = tier === 'three' ? !wantRight || rightAuto : true
  // 用户手动折叠 + 空间仍不足时同样让渡轨道。
  const releaseRight = rightHidden && centerReserved < CENTER_PRESSURE
  const centerAfterRight = releaseRight ? shellW - rail : centerReserved
  const leftAuto = wantLeft && centerAfterRight < CENTER_PRESSURE
  const releaseLeft = (!wantLeft || leftAuto) && centerAfterRight < CENTER_PRESSURE
  return { leftAuto, rightAuto, releaseLeft, releaseRight }
}

/**
 * 响应式封装：window resize + tier/want 双侧意图任一变化即重算（ComputedRef 依赖
 * 自动追踪）。setup 内即时求值；监听随 effect scope 注销；SSR（无 window）防御。
 */
export function useRailSpace(
  tier: Readonly<Ref<RailTier>>,
  wantLeft: Readonly<Ref<boolean>>,
  wantRight: Readonly<Ref<boolean>>,
): ComputedRef<RailSpaceState> {
  const vw = ref(typeof window === 'undefined' ? 0 : window.innerWidth)
  function onResize(): void {
    vw.value = window.innerWidth
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onResize)
    onScopeDispose(() => window.removeEventListener('resize', onResize))
  }
  return computed(() => solveRailSpace(vw.value, tier.value, wantLeft.value, wantRight.value))
}
