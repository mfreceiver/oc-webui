<script setup lang="ts">
/**
 * 框架注入通知条目卡（需求 1，ocdroid CompletedTaskCard 模式）：
 *  - 数据源是 blocks.ts 的 FrameworkNoticeBlock（user 消息里的 task 完成通知
 *    XML / 跨会话通知首行标记），不再显示成用户气泡；
 *  - Lane F1：头部使用 ToolCardShell，随消息列填满可用宽度，
 *    背景统一 surface-variant 透明体系；
 *  - 折叠态：透明无边框单行（图标 + title + subtitle 截断），点击标题栏 toggle；
 *  - 展开态：浅底 + 边框，正文 markdown 渲染（复用 renderMarkdown，sanitize
 *    输出，与消息正文同管线，零新依赖）；
 *  - 展开态由外部持有（ChatMessageList 级 Record，key=messageId），本组件
 *    纯受控：prop expanded + emit toggle(messageId)；
 *  - 图标区分：task → 完成对勾圆；notify → 双气泡（IconForum）。
 */
import { computed, ref, watch } from 'vue'
import { renderMarkdown } from '../../markdown/renderer'
import { handleCodeCopyClick } from '../../markdown/codeCopy'
import { IconCheckCircle, IconForum } from './icons'
import ToolCardShell from './ToolCardShell.vue'

const props = withDefaults(defineProps<{
  /** 持有展开态的键（消息 id；ChatMessageList 级 Map 的 key）。 */
  messageId: string
  kind: 'task' | 'notify'
  title: string
  subtitle?: string
  body?: string
  /** 折叠/展开受控态（父级注入，不在本组件内部翻转）。 */
  expanded?: boolean
}>(), { subtitle: '', body: '', expanded: false })

const emit = defineEmits<{ toggle: [messageId: string] }>()

const subtitle = computed(() => {
  const normalized = props.subtitle.replace(/\s+/g, ' ').trim()
  return normalized.length <= 50 ? normalized : `${normalized.slice(0, 50)}…`
})

/** 正文只在第一次展开时生成并缓存，折叠通知不支付 markdown 渲染成本。 */
const bodyHtml = ref('')
watch(
  () => [props.expanded, props.body] as const,
  ([expanded]) => {
    if (expanded && bodyHtml.value === '') bodyHtml.value = renderMarkdown(props.body)
  },
  { immediate: true },
)
</script>

<template>
  <div
    class="notice"
    :class="{ 'notice--open': expanded }"
    data-testid="framework-notice"
    :data-kind="kind"
  >
    <ToolCardShell
      class="notice__shell"
      :class="{ 'notice__shell--task': kind === 'task', 'notice__shell--notify': kind !== 'task' }"
      interactive
      :icon="kind === 'task' ? IconCheckCircle : IconForum"
      :title="title"
      :subtitle="subtitle || undefined"
      :chevron="true"
      :expanded="expanded"
      data-testid="framework-notice-toggle"
      :aria-expanded="expanded"
      @select="emit('toggle', messageId)"
    />
    <div v-if="expanded" class="notice__body" data-testid="framework-notice-body">
      <!-- eslint-disable-next-line vue/no-v-html -->
      <div class="notice__md markdown-content" v-html="bodyHtml" @click="handleCodeCopyClick"></div>
    </div>
  </div>
</template>

<style scoped>
/* 通知卡与工具卡共用消息列全宽，展开态仅额外承载 Markdown。 */
.notice {
  display: flex;
  flex-direction: column;
  min-width: 0;
  width: 100%;
  border-radius: var(--r-md);
}

.notice__shell--task :deep(.tool-card__icon) {
  color: var(--state-success-fg);
}
.notice__shell--notify :deep(.tool-card__icon) {
  color: var(--on-surface-variant);
}

/* 展开态：白色卡面 + 边框（与 ToolCardShell 展开态同规格，不透 hash 底色）。 */
.notice--open {
  background: var(--surface);
  border: 1px solid var(--outline);
}

.notice__body {
  padding: var(--sp-1) var(--sp-2) var(--sp-2);
}

.notice__md {
  font-size: var(--fs-small);
  line-height: var(--lh-body);
  color: var(--on-surface);
}
</style>
