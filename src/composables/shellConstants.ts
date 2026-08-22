/**
 * shellConstants：布局宽度单一来源（B2 几何批：流体轨常量）。
 *
 * 轨道宽度不再固定，而是「吃余量生长」：DOCKED 栏从最小宽起步，中栏内容列
 * 达到 C_CAP 后的剩余空间按「右轨先长、左轨后长」的次序分配给轨道。
 * 所有 dock 阈值均由此处常量派生，修改布局参数只需改动本文件。
 *
 * 命名规约：全大写 + 下划线，语义前缀（L_/R_/C_/SHELL_/DRAWER_/CHAT_）。
 */

// ======================== 外壳整体 ========================

/**
 * shell 整体最大宽度（px）。CSS: `width: min(100%, var(--shell-max-width))`。
 * 求解器以 S = min(vw, SHELL_MAX_WIDTH) 为基准；≥ 此宽后几何冻结（H 带）。
 */
export const SHELL_MAX_WIDTH = 1800

// ======================== 中栏内容列 ========================

/**
 * 中栏内容列下限（px）：分配优先级最高——轨道生长不得把中栏挤到该值以下
 * （dock 迟滞 stay 侧允许短时低至 640，见 usePaneState）。
 */
export const C_FLOOR = 720

/** 右轨 pin（固定）时的 dock 恢复阈值（px）：K_after ≥ 880。 */
export const C_COMFORT = 880

/**
 * 中栏内容列宽度帽（px）：K(V) = min(C(V), C_CAP) 单调不减。
 * 与 style.css 的 `--chat-measure: 1080px` 对齐（复用 CHAT_MEASURE），
 * 改动任一处须同步另一处。
 */
export const CHAT_MEASURE = 1080
export const C_CAP = CHAT_MEASURE

// ======================== 流体轨道 ========================

/** 左轨最小宽（px）：DOCKED 起步宽（dock@S−L_MIN≥720 / undock@<640）。 */
export const L_MIN = 300
/** 左轨最大宽（px）：吃余量最多长到 400（+L_GROW）。 */
export const L_MAX = 400

/** 右轨最小宽（px）：DOCKED 起步宽。 */
export const R_MIN = 320
/** 右轨最大宽（px）：吃余量最多长到 400（+R_GROW）。 */
export const R_MAX = 400

/**
 * 余量生长分配次序（oracle 设计稿）：K 达 C_CAP 后，右轨先长 R_GROW（80，
 * 320→400），剩余再给左轨长 L_GROW（100，300→400）；仍有剩余则作 gutter。
 * S=1800 时 slack 恰为 100 = R_GROW+L_GROW·0.2，形成 H 带冻结值
 * L=320 / R=400 / K=1080。
 */
export const R_GROW = 80
export const L_GROW = 100

// ======================== 拖拽调宽（B4） ========================

/**
 * 用户显式拖宽上限（px）：DOCKED 栏可拖出流体档之外的宽度（S4 手柄）。
 * 区间：左 [L_MIN, L_DRAG_MAX]、右 [R_MIN, R_DRAG_MAX]；未拖（null）走流体
 * 生长。拖宽值参与 dock 迟滞判定（eff 口径：拖 480 后左轨 dock 阈值耦合为
 * S−480 ≥ C_FLOOR）。dock/流体生长常量（L_MAX/R_MAX）不受此影响。
 */
export const L_DRAG_MAX = 480
export const R_DRAG_MAX = 640

/** 键盘步进（px）：手柄 focus 后 ArrowLeft/Right 调宽步长。 */
export const DRAG_STEP = 16

// ======================== 抽屉宽度（one 档，几何不变） ========================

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
