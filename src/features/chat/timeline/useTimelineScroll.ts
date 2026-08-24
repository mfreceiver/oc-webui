import { nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

export interface TimelineScroll {
  container: Ref<HTMLElement | null>
  topSentinel: Ref<HTMLElement | null>
  bottomSentinel: Ref<HTMLElement | null>
  atBottom: Ref<boolean>
  isScrolling: Ref<boolean>
  showJumpButton: Ref<boolean>
  jumpFading: Ref<boolean>
  onScroll(): void
  scrollToBottom(behavior?: ScrollBehavior): void
  followContentGrowth(): void
}

const AT_BOTTOM_THRESHOLD = 80
const SCROLLBAR_IDLE_MS = 800
const JUMP_IDLE_MS = 1000
const JUMP_FADE_MS = 300

export function useTimelineScroll(
  revision: Ref<number>,
  itemCount: Ref<number>,
  paginationCursor: Ref<string | null>,
  sessionID: Ref<string>,
  onReachTop: () => boolean,
): TimelineScroll {
  const container = ref<HTMLElement | null>(null)
  const topSentinel = ref<HTMLElement | null>(null)
  const bottomSentinel = ref<HTMLElement | null>(null)
  const atBottom = ref(true)
  const isScrolling = ref(false)
  const showJumpButton = ref(false)
  const jumpFading = ref(false)
  let topObserver: IntersectionObserver | null = null
  let initialized = false
  let scrollbarTimer: ReturnType<typeof setTimeout> | null = null
  let jumpIdleTimer: ReturnType<typeof setTimeout> | null = null
  let jumpFadeTimer: ReturnType<typeof setTimeout> | null = null
  let prependAnchor: { scrollHeight: number; scrollTop: number; itemCount: number } | null = null
  let restoringPrependAnchor = false

  function clearTimer(timer: ReturnType<typeof setTimeout> | null): void {
    if (timer !== null) clearTimeout(timer)
  }

  function hideJumpButton(): void {
    clearTimer(jumpIdleTimer)
    clearTimer(jumpFadeTimer)
    jumpIdleTimer = null
    jumpFadeTimer = null
    showJumpButton.value = false
    jumpFading.value = false
  }

  function revealJumpButton(): void {
    clearTimer(jumpIdleTimer)
    clearTimer(jumpFadeTimer)
    showJumpButton.value = true
    jumpFading.value = false
    jumpIdleTimer = setTimeout(() => {
      jumpFading.value = true
      jumpFadeTimer = setTimeout(() => {
        showJumpButton.value = false
        jumpFading.value = false
        jumpFadeTimer = null
      }, JUMP_FADE_MS)
      jumpIdleTimer = null
    }, JUMP_IDLE_MS)
  }

  function updateAtBottom(): void {
    const root = container.value
    if (root === null) return
    const distance = Math.max(0, root.scrollHeight - root.scrollTop - root.clientHeight)
    atBottom.value = distance < AT_BOTTOM_THRESHOLD
  }

  function onScroll(): void {
    updateAtBottom()
    isScrolling.value = true
    clearTimer(scrollbarTimer)
    scrollbarTimer = setTimeout(() => {
      isScrolling.value = false
      scrollbarTimer = null
    }, SCROLLBAR_IDLE_MS)
    if (atBottom.value || itemCount.value === 0) hideJumpButton()
    else revealJumpButton()
  }

  function scrollToBottom(behavior: ScrollBehavior = 'auto'): void {
    atBottom.value = true
    hideJumpButton()
    if (behavior === 'smooth') {
      bottomSentinel.value?.scrollIntoView({ block: 'end', behavior })
      return
    }
    const root = container.value
    if (root !== null) root.scrollTop = root.scrollHeight
  }

  async function followContentGrowth(): Promise<void> {
    if (!initialized || !atBottom.value || prependAnchor !== null) return
    await nextTick()
    if (initialized && atBottom.value && prependAnchor === null) scrollToBottom()
  }

  function requestOlderMessages(): void {
    const root = container.value
    if (root === null || prependAnchor !== null) return
    const anchor = { scrollHeight: root.scrollHeight, scrollTop: root.scrollTop, itemCount: itemCount.value }
    if (!onReachTop()) return
    prependAnchor = anchor
  }

  async function restorePrependAnchor(): Promise<void> {
    if (prependAnchor === null || restoringPrependAnchor) return
    restoringPrependAnchor = true
    const anchor = prependAnchor
    await nextTick()
    const root = container.value
    if (root !== null) {
      root.scrollTop = anchor.scrollTop + Math.max(0, root.scrollHeight - anchor.scrollHeight)
      updateAtBottom()
    }
    prependAnchor = null
    restoringPrependAnchor = false
  }

  onMounted(() => {
    const root = container.value
    if (root === null || typeof IntersectionObserver === 'undefined') return
    topObserver = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) requestOlderMessages() }, { root })
    if (topSentinel.value !== null) topObserver.observe(topSentinel.value)
  })
  onBeforeUnmount(() => {
    topObserver?.disconnect()
    clearTimer(scrollbarTimer)
    clearTimer(jumpIdleTimer)
    clearTimer(jumpFadeTimer)
  })
  watch(sessionID, async () => {
    initialized = false
    prependAnchor = null
    restoringPrependAnchor = false
    atBottom.value = true
    hideJumpButton()
    await nextTick()
    if (itemCount.value === 0) return
    initialized = true
    scrollToBottom()
  })
  watch(itemCount, async (count) => {
    if (initialized || count === 0) return
    await nextTick()
    if (initialized || itemCount.value === 0) return
    initialized = true
    scrollToBottom()
  }, { immediate: true })
  watch(itemCount, (count) => {
    if (prependAnchor !== null && count > prependAnchor.itemCount) void restorePrependAnchor()
  })
  watch(paginationCursor, (_cursor, previousCursor) => {
    if (prependAnchor !== null && paginationCursor.value !== previousCursor) void restorePrependAnchor()
  })
  watch(revision, async () => {
    if (!initialized || !atBottom.value || prependAnchor !== null) return
    await nextTick()
    if (initialized && atBottom.value && prependAnchor === null) scrollToBottom()
  })
  return {
    container,
    topSentinel,
    bottomSentinel,
    atBottom,
    isScrolling,
    showJumpButton,
    jumpFading,
    onScroll,
    scrollToBottom,
    followContentGrowth,
  }
}
