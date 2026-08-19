/**
 * 运行计时器（redesign §3.6 RunningPill mm:ss）：
 * running 变 true 起计时（清零），每秒 tick；变 false 停止（保留最后值，
 * 组件通常随 v-if 卸载）。label 恒 mm:ss（≥1h 溢出到 mm 进位，不做小时位——
 * 生成场景足够）。
 */
import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'

export interface UseElapsedTimerReturn {
  elapsedSec: Ref<number>
  /** mm:ss 格式化标签。 */
  elapsedLabel: Ref<string>
}

export function useElapsedTimer(running: Ref<boolean>): UseElapsedTimerReturn {
  const elapsedSec = ref(0)
  let startedAt = 0
  let timer: ReturnType<typeof setInterval> | null = null

  function stop(): void {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  watch(
    running,
    (r) => {
      if (r) {
        startedAt = Date.now()
        elapsedSec.value = 0
        stop()
        timer = setInterval(() => {
          elapsedSec.value = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
        }, 1000)
      } else {
        stop()
      }
    },
    { immediate: true },
  )

  onScopeDispose(stop)

  const elapsedLabel = computed(() => {
    const m = Math.floor(elapsedSec.value / 60)
    const s = elapsedSec.value % 60
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  })

  return { elapsedSec, elapsedLabel }
}
