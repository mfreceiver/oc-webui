/**
 * syncedSpinnerStyle()：负 animation-delay 对齐全局 800ms spin 周期时钟，
 * 使同屏所有 spinner 同速同相位（不因各自挂载时刻不同而相位错开）。
 *
 * 数学依据：animation-delay = -(t₀ mod 800ms) → 动画起点落在绝对时钟的 800ms
 * 网格上。任意时刻挂载的 spinner 角度都是绝对时间的同一函数 → 必然同相位。
 *
 * ⚠️ 调用契约（冻结 bug 修复）：**每个 spinner 元素挂载时调用一次**——通过
 * SyncedSpinner 包装组件实现（其 setup 恰在元素实际挂载时执行），条件渲染
 * 的 spinner 不再复用消费组件 setup 时的陈旧采样；此后渲染绝不重算。
 *
 * 为什么不能每次渲染实时取值：重写元素的 animation-delay 会让浏览器把运行中
 * 的动画 seek 到按新 delay 计算的相位；而渲染函数执行时刻 ≠ 样式提交时刻
 * （下一帧），每次 seek 都把环拨回该时间差。busy/SSE composite 状态流驱动的
 * 高频重渲染下，环的净前进 ≈ 0 → 「所有 spinner 静止不动」。固定为挂载时刻
 * 的单一 delay 后浏览器不再 seek，动画原生匀速旋转，且网格相位恒为
 * (now mod 800ms)，跨实例同步目标不受影响。
 *
 * 使用方式：不要直接调用——用 SyncedSpinner 组件：
 *   <SyncedSpinner data-testid="..." title="..." aria-label="..." />
 */

const SPIN_PERIOD_MS = 800

/**
 * 挂载时刻快照（无缓存——不同实例各自取值仍落在同一 800ms 网格上，保持同步）。
 * 返回值已冻结：防止调用方在渲染期间就地改写导致同样的 seek 问题。
 */
export function syncedSpinnerStyle(): Readonly<Record<string, string>> {
  const offset = ((Date.now() % SPIN_PERIOD_MS) / 1000).toFixed(3)
  return Object.freeze({ animationDelay: `-${offset}s` })
}
