// v5 原语：模块级 toast 状态（单例）。任何组件树位置调用 useToast() 共享同一栈，
// ToastHost 挂载一次即可全局渲染。
// - push(message, { kind, duration })：kind info|success|error；
//   duration 默认 4000ms，传 0 表示常驻（须手动 remove）。
// - remove(id)：手动移除并清理计时器。
// - clear()：清空（测试隔离用）。
import { readonly, ref } from 'vue'

export type ToastKind = 'info' | 'success' | 'error'

export interface Toast {
  id: number
  kind: ToastKind
  message: string
  /** 自动过期毫秒；0 = 常驻。 */
  duration: number
}

export interface PushToastOptions {
  kind?: ToastKind
  /** 过期毫秒；默认 4000，0 = 常驻。 */
  duration?: number
}

export const DEFAULT_TOAST_DURATION = 4000

const toasts = ref<Toast[]>([])
let seq = 0
const timers = new Map<number, ReturnType<typeof setTimeout>>()

function remove(id: number): void {
  const timer = timers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    timers.delete(id)
  }
  toasts.value = toasts.value.filter((toast) => toast.id !== id)
}

function push(message: string, options: PushToastOptions = {}): number {
  const id = ++seq
  const kind = options.kind ?? 'info'
  const duration = options.duration ?? DEFAULT_TOAST_DURATION
  toasts.value = [...toasts.value, { id, kind, message, duration }]
  if (duration > 0) {
    timers.set(id, setTimeout(() => remove(id), duration))
  }
  return id
}

function clear(): void {
  timers.forEach((timer) => clearTimeout(timer))
  timers.clear()
  toasts.value = []
}

export function useToast() {
  return {
    /** 只读栈（渲染用）。 */
    toasts: readonly(toasts),
    push,
    remove,
    clear,
  }
}

export type UseToast = ReturnType<typeof useToast>
