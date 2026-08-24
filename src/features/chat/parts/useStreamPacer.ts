import { onScopeDispose, ref, watch, type Ref } from 'vue'

export const STREAM_WINDOW_MS = 150

export interface StreamPacer {
  displayText: Ref<string>
  flush(): void
}

export function useStreamPacer(text: Ref<string>, done: Ref<boolean>): StreamPacer {
  const displayText = ref(text.value)
  let timer: ReturnType<typeof setTimeout> | null = null
  let hasFlushed = text.value.length > 0
  let lastFlushAt = hasFlushed ? Date.now() : 0

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  function flush(): void {
    clearTimer()
    displayText.value = text.value
    hasFlushed = true
    lastFlushAt = Date.now()
  }

  function scheduleFlush(delay: number): void {
    if (timer !== null) return
    timer = setTimeout(flush, delay)
  }

  watch([text, done], () => {
    if (done.value) {
      flush()
      return
    }
    if (text.value === displayText.value) return
    if (!hasFlushed) {
      flush()
      return
    }
    const elapsed = Date.now() - lastFlushAt
    if (elapsed >= STREAM_WINDOW_MS) flush()
    else scheduleFlush(STREAM_WINDOW_MS - elapsed)
  }, { flush: 'sync' })

  onScopeDispose(clearTimer)
  return { displayText, flush }
}
