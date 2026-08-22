/**
 * shellConstants：布局宽度单一来源。
 *
 * 所有轨道、抽屉、外壳最大宽、中栏压力阈值、聊天列宽度常量在此统一维护。
 * 修改轨道宽/抽屉宽/压力阈值等布局参数时，只需改动此文件——
 * usePaneSpace、MainShell.vue 样式、style.css 中由 MainShell 独占消费的变量
 * 均由此驱动。
 *
 * 命名规约：全大写 + 下划线，语义前缀（RAIL_/TWO_/DRAWER_/SHELL_/CENTER_/CHAT_）。
 */

// ======================== 三栏轨道宽度 ========================

/** three 档左右轨固定宽度（px）。CSS: `--shell-three-rail: 400px`。 */
export const RAIL_THREE = 400

/** two 档左轨 clamp 下限（px）。CSS: `--shell-two-rail: clamp(280px, 30vw, 320px)`。 */
export const TWO_RAIL_MIN = 280
/** two 档左轨 clamp 上限（px）。 */
export const TWO_RAIL_MAX = 320
/** two 档左轨 vw 比例。0.3 = 30vw。 */
export const TWO_RAIL_VW = 0.3

/** two 档左轨 JS 计算函数：镜像 CSS `clamp(280px, 30vw, 320px)`。 */
export function railTwoWidth(vw: number): number {
  return Math.min(TWO_RAIL_MAX, Math.max(TWO_RAIL_MIN, vw * TWO_RAIL_VW))
}

// ======================== 外壳整体 ========================

/** shell 整体最大宽度（px）。CSS: `width: min(100%, 1800px)`。 */
export const SHELL_MAX_WIDTH = 1800

// ======================== 中栏压力阈值 ========================

/**
 * 中栏预留宽度低于此值（px）时触发侧栏轨道压力卸载（DOCKED → AUTO_HIDDEN）。
 * CSS/JS 双侧同步的数值源。
 */
export const CENTER_PRESSURE = 720

/**
 * 压力解除恢复阈值（px）：中栏预留 ≥ 此值时 AUTO_HIDDEN 自动回归 DOCKED。
 * 与 CENTER_PRESSURE 构成迟滞带 [720, 800)（Δ80）——带内保持上一帧状态，
 * 防止视口在阈值附近往复时侧栏闪烁装卸。B1 状态机批引入。
 */
export const CENTER_RESTORE = 800

// ======================== 抽屉宽度 ========================

/** 左抽屉基准宽（px）。CSS: `min(320px, 85vw)`。 */
export const DRAWER_LEFT = 320
/** 左抽屉 vw 比例。0.85 = 85vw。 */
export const DRAWER_LEFT_VW = 0.85

/** 右抽屉基准宽（px）。CSS: `min(400px, 90vw)`。 */
export const DRAWER_RIGHT = 400
/** 右抽屉 vw 比例。0.90 = 90vw。 */
export const DRAWER_RIGHT_VW = 0.90

// ======================== 聊天列布局 ========================

/**
 * 聊天列内联 padding（px）。--chat-inline-gutter: var(--sp-4) = 16px。
 * 定义于 style.css，仅供 chat 组件消费；此处提供 JS 访问路径。
 */
export const CHAT_INLINE_GUTTER = 16

/**
 * 聊天列最大宽度（px）。--chat-measure: 1080px。
 * 定义于 style.css，仅供 chat 组件消费；此处提供 JS 访问路径。
 */
export const CHAT_MEASURE = 1080
