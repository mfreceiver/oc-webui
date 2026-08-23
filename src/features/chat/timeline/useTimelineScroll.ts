import { nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

export interface TimelineScroll {
  container: Ref<HTMLElement | null>
  topSentinel: Ref<HTMLElement | null>
  bottomSentinel: Ref<HTMLElement | null>
  atBottom: Ref<boolean>
  scrollToBottom(behavior?: ScrollBehavior): void
}

export function useTimelineScroll(revision: Ref<number>, onReachTop: () => void): TimelineScroll {
  const container = ref<HTMLElement | null>(null)
  const topSentinel = ref<HTMLElement | null>(null)
  const bottomSentinel = ref<HTMLElement | null>(null)
  const atBottom = ref(true)
  let topObserver: IntersectionObserver | null = null
  let bottomObserver: IntersectionObserver | null = null

  function scrollToBottom(behavior: ScrollBehavior = 'auto'): void {
    bottomSentinel.value?.scrollIntoView({ block: 'end', behavior })
  }

  onMounted(() => {
    const root = container.value
    if (root === null || typeof IntersectionObserver === 'undefined') return
    topObserver = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) onReachTop() }, { root })
    bottomObserver = new IntersectionObserver(([entry]) => { atBottom.value = entry?.isIntersecting === true }, { root, threshold: 0.95 })
    if (topSentinel.value !== null) topObserver.observe(topSentinel.value)
    if (bottomSentinel.value !== null) bottomObserver.observe(bottomSentinel.value)
  })
  onBeforeUnmount(() => { topObserver?.disconnect(); bottomObserver?.disconnect() })
  watch(revision, async () => { if (atBottom.value) { await nextTick(); scrollToBottom() } })
  return { container, topSentinel, bottomSentinel, atBottom, scrollToBottom }
}
