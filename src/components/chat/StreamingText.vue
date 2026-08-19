<script setup lang="ts">
/**
 * 流式正文（redesign §3.4 StreamingText）：
 *  - 流式期（done=false）：纯文本渲染（pre-wrap，无 markdown 解析）——避免每个
 *    节流窗口都跑一次 markdown 管线；
 *  - done=true：一次性 renderMarkdown（renderer 输出已 sanitize——R8/R10 评审），
 *    切换只发生一次；
 *  - ResizeObserver 记录历史最大内容高度 → min-height 防塌陷：纯文本 → markdown
 *    的一次性切换（或高度抖动）不会让滚动锚点瞬间上移；
 *  - atBottom 跟滚由父级（ChatMessageList）驱动，本组件只管渲染。
 */
import { computed, inject, onMounted, onUnmounted, ref } from 'vue'
import { ensureHighlighter, renderMarkdown } from '../../markdown/renderer'
import { BODY_CLICK_KEY } from './ChatMessageList.vue'

const props = defineProps<{
  /** 节流后的展示文本（useStreamPacer.displayText）。 */
  text: string
  /** 终态：一次性切换到 markdown 渲染。 */
  done?: boolean
}>()

/** markdown 渲染体内的 file 链接点击委托（ChatView provide）。 */
const onBodyClick = inject(BODY_CLICK_KEY, undefined)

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
})

/** 高亮器异步就绪信号——invalidate markdown computed（renderer 模块级纯函数）。 */
const highlighterReady = ref(false)
void ensureHighlighter().then((ready) => {
  highlighterReady.value = ready
})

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
    <!-- eslint-disable-next-line vue/no-v-html -->
    <div
      v-if="done"
      ref="bodyEl"
      class="streaming-text__md"
      data-testid="message-live-body"
      v-html="html"
      @click="onBodyClick?.($event)"
    ></div>
    <div
      v-else
      ref="bodyEl"
      class="streaming-text__plain"
      data-testid="message-live-body"
    >{{ text }}</div>
  </div>
</template>

<style scoped>
.streaming-text {
  min-width: 0;
}

.streaming-text__plain {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: var(--fs-body);
  color: var(--on-surface);
}

.streaming-text__md {
  font-size: var(--fs-body);
  color: var(--on-surface);
}

.streaming-text__md :deep(p) {
  margin: 0 0 var(--sp-2);
}

.streaming-text__md :deep(p:last-child) {
  margin-bottom: 0;
}
</style>
