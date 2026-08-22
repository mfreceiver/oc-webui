/**
 * useNowTick()：模块级单例的 reactive now，按 intervalMs 自动 tick。
 * document.hidden 时暂停（visibilitychange），节省资源。
 *
 * 所有消费者共用同一个 setInterval。第一次调用时启动，后续调用复用。
 * 引用计数归零时全量释放（clearInterval + removeEventListener）。
 * document 不可用环境（SSR）返回冻结的 { now: Date.now() }。
 */

import { onScopeDispose, reactive } from 'vue'

const DEFAULT_INTERVAL_MS = 30_000

let intervalId: ReturnType<typeof setInterval> | null = null
let refCount = 0
/** 首个调用者传入的 intervalMs，可见性恢复时沿用该值而非 DEFAULT。 */
let activeIntervalMs = DEFAULT_INTERVAL_MS

/** 响应式 now 对象——所有消费者共享同一引用。 */
const shared = reactive({ now: Date.now() })

function tick(): void {
  shared.now = Date.now()
}

function start(ms: number): void {
  // 初始即隐藏时不启动（避免无谓 timer）
  if (document.hidden) return
  if (intervalId !== null) return
  tick()
  intervalId = setInterval(tick, ms)
}

function stop(): void {
  if (intervalId !== null) {
    clearInterval(intervalId)
    intervalId = null
  }
}

function onVisChange(): void {
  if (document.hidden) {
    stop()
  } else {
    tick()
    // 恢复可见时用 activeIntervalMs（首个调用者传入的值）
    if (refCount > 0) start(activeIntervalMs)
  }
}

let bound = false
function bindVisibility(): void {
  if (bound || typeof document === 'undefined') return
  bound = true
  document.addEventListener('visibilitychange', onVisChange)
}

function unbindVisibility(): void {
  if (!bound || typeof document === 'undefined') return
  bound = false
  document.removeEventListener('visibilitychange', onVisChange)
}

/**
 * 返回 reactive `{ now: number }`，随全局 tick 自动更新。
 * 默认 30s 间隔，所有调用者共享同一 interval。
 * 在 component setup 中调用，onScopeDispose 自动减少引用计数。
 * document.hidden 时 interval 暂停。
 * 引用计数归零时全量释放。
 *
 * SSR / document 不可用环境：返回冻结的 { now: Date.now() }，不创建任何 timer。
 */
export function useNowTick(intervalMs: number = DEFAULT_INTERVAL_MS): { readonly now: number } {
  // SSR 守卫——document 不可用时返回冻结值，不创建任何 timer/监听
  if (typeof document === 'undefined') {
    return Object.freeze({ now: Date.now() })
  }

  refCount++
  // 首个调用者的 intervalMs 成为活跃值
  if (refCount === 1) activeIntervalMs = intervalMs
  start(intervalMs)
  bindVisibility()

  onScopeDispose(() => {
    refCount--
    if (refCount <= 0) {
      stop()
      unbindVisibility()
    }
  })

  return shared
}

/**
 * 测试专用：重置模块级状态，清理所有 timer/listener。
 * 不导出到公共 API，仅在测试中通过 import type 访问。
 */
/* @internal */
export function _resetNowTick(): void {
  stop()
  unbindVisibility()
  refCount = 0
  activeIntervalMs = DEFAULT_INTERVAL_MS
}
