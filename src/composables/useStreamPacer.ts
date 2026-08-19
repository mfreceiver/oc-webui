/**
 * 流式渲染节流器（redesign §3.4 useStreamPacer）：
 * token 流是高频小增量，若每个 chunk 都触发一次 Vue 重渲染 + DOM 写，长回复
 * 会卡顿。规则：
 *  - 距上次渲染 ≥150ms（窗口外）：首字节/新 chunk 立即更新 displayText；
 *  - 窗口内：只标记 pending，不渲染；窗口到期 flush 一次（取最新全文）；
 *  - liveDone（终态）到达：无条件立即 flush——终稿不得滞留在节流窗口里。
 * displayText 是渲染唯一数据源（StreamingText 消费）；liveText 本体不动。
 */
import { onScopeDispose, ref, watch, type Ref } from 'vue'

/** §3.4：节流窗口 150ms。 */
export const STREAM_WINDOW_MS = 150

export interface UseStreamPacerReturn {
  /** 节流后的展示文本（渲染侧唯一数据源）。 */
  displayText: Ref<string>
  /** 立即对齐到最新全文（终态/卸载前兜底；幂等）。 */
  flush: () => void
}

export function useStreamPacer(liveText: Ref<string>, liveDone: Ref<boolean>): UseStreamPacerReturn {
  const displayText = ref(liveText.value)
  let lastFlushAt = 0
  let pending = false
  let timer: ReturnType<typeof setTimeout> | null = null

  function cancelTimer(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function flush(): void {
    cancelTimer()
    pending = false
    lastFlushAt = Date.now()
    displayText.value = liveText.value
  }

  watch(liveText, () => {
    // 终态后仍有尾帧到达 → 立即同步（不交窗口）。
    if (liveDone.value) {
      flush()
      return
    }
    const now = Date.now()
    if (!pending && now - lastFlushAt >= STREAM_WINDOW_MS) {
      // 窗口外：立即更新（首字节即显——lastFlushAt 初值 0 恒满足）。
      flush()
      return
    }
    // 窗口内：只标记；定时器到期统一 flush。
    pending = true
    if (timer === null) {
      const wait = Math.max(STREAM_WINDOW_MS - (now - lastFlushAt), 0)
      timer = setTimeout(flush, wait)
    }
  })

  watch(liveDone, (done) => {
    if (done) flush()
  })

  onScopeDispose(cancelTimer)

  return { displayText, flush }
}
