<script setup lang="ts">
/**
 * 流式正文（redesign §3.4 StreamingText）：
 *  - 流式期（done=false）：纯文本渲染（pre-wrap），避免未闭合 markdown 在每个
 *    节流窗口中改变布局；liveDone 后一次性切换为 renderMarkdown；
 *  - ResizeObserver 记录历史最大内容高度 → min-height 防塌陷：Shiki 高亮器
 *    异步就绪（fallback fence → shiki 输出）或高度抖动不会让滚动锚点瞬间上移；
 *  - atBottom 跟滚由父级（ChatMessageList）驱动，本组件只管渲染。
 */
import { computed, inject, onMounted, onUnmounted, ref } from 'vue'
import { offHighlighterReady, onHighlighterReady, renderMarkdown } from '../../markdown/renderer'
import { BODY_CLICK_KEY } from './ChatMessageList.vue'
import { handleCodeCopyClick } from '../../markdown/codeCopy'

const props = defineProps<{
  /** 节流后的展示文本（useStreamPacer.displayText）。 */
  text: string
  /** generation 已进入 session_idle 终态；完成态才渲染 Markdown。 */
  done: boolean
}>()

/** markdown 渲染体内的 file 链接点击委托（ChatView provide）。 */
const onBodyClick = inject(BODY_CLICK_KEY, undefined)

function onMarkdownClick(event: MouseEvent): void {
  if (handleCodeCopyClick(event)) return
  onBodyClick?.(event)
}

const bodyEl = ref<HTMLElement | null>(null)
/** 历史最大内容高度（px）——切换渲染形态时 container 不回缩。 */
const minHeight = ref(0)
let observer: ResizeObserver | null = null

onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || bodyEl.value === null) return
  observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      if (entry.contentRect.height > minHeight.value) {
        minHeight.value = entry.contentRect.height
      }
    }
  })
  observer.observe(bodyEl.value)
})

onUnmounted(() => {
  observer?.disconnect()
  observer = null
  offHighlighterReady(onHighlighter)
})

/** 高亮器异步就绪信号——invalidate markdown computed（renderer 模块级纯函数）。 */
const highlighterReady = ref(false)
// F-040：预热改订阅（挂载零加载，首遇代码块由 renderer 触发，就绪后失效重渲染）。
const onHighlighter = (ready: boolean) => {
  highlighterReady.value = ready
}
onHighlighterReady(onHighlighter)

const html = computed(() => {
  void highlighterReady.value
  return renderMarkdown(props.text)
})
</script>

<template>
  <div
    class="streaming-text"
    :style="minHeight > 0 ? { minHeight: `${minHeight}px` } : undefined"
  >
    <div
      ref="bodyEl"
      :class="props.done ? 'streaming-text__md markdown-content' : 'streaming-text__plain'"
      data-testid="message-live-body"
      @click="onMarkdownClick"
    >
      <!-- eslint-disable-next-line vue/no-v-html -->
      <span v-if="props.done" v-html="html"></span>
      <template v-else>{{ props.text }}</template>
    </div>
  </div>
</template>

<style scoped>
.streaming-text {
  min-width: 0;
}

.streaming-text__md {
  font-size: var(--fs-body);
  line-height: var(--lh-prose);
  color: var(--on-surface);
}

.streaming-text__plain {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: var(--fs-body);
  color: var(--on-surface);
}

</style>
