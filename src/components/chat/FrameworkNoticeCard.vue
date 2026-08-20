<script setup lang="ts">
/**
 * 框架注入通知条目卡（需求 1，ocdroid CompletedTaskCard 模式）：
 *  - 数据源是 blocks.ts 的 FrameworkNoticeBlock（user 消息里的 task 完成通知
 *    XML / 跨会话通知首行标记），不再显示成用户气泡；
 *  - 折叠态：透明无边框单行（图标 + title + subtitle 截断），点击标题栏 toggle；
 *  - 展开态：浅底 + 边框，正文 markdown 渲染（复用 renderMarkdown，sanitize
 *    输出，与消息正文同管线，零新依赖）；
 *  - 展开态由外部持有（ChatMessageList 级 Record，key=messageId），本组件
 *    纯受控：prop expanded + emit toggle(messageId)；
 *  - 图标区分：task → 完成对勾圆；notify → 双气泡（IconForum）。
 */
import { computed } from 'vue'
import { renderMarkdown } from '../../markdown/renderer'
import { handleCodeCopyClick } from '../../markdown/codeCopy'
import { IconCheckCircle, IconForum, IconKeyboardArrowDown } from './icons'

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

/** 展开态正文 HTML（renderMarkdown 纯函数 + sanitize；rows 预计算同源）。 */
const bodyHtml = computed(() => renderMarkdown(props.body))
</script>

<template>
  <div
    class="notice"
    :class="{ 'notice--open': expanded }"
    data-testid="framework-notice"
    :data-kind="kind"
  >
    <button
      type="button"
      class="notice__head"
      data-testid="framework-notice-toggle"
      :aria-expanded="expanded"
      @click="emit('toggle', messageId)"
    >
      <IconCheckCircle v-if="kind === 'task'" :size="16" class="notice__icon" />
      <IconForum v-else :size="16" class="notice__icon notice__icon--notify" />
      <span class="notice__title">{{ title }}</span>
      <span
        v-if="subtitle !== ''"
        class="notice__subtitle"
        data-testid="framework-notice-subtitle"
        >{{ subtitle }}</span
      >
      <IconKeyboardArrowDown
        :size="16"
        class="notice__chevron"
        :class="{ 'notice__chevron--open': expanded }"
      />
    </button>
    <div v-if="expanded" class="notice__body" data-testid="framework-notice-body">
      <!-- eslint-disable-next-line vue/no-v-html -->
      <div class="notice__md markdown-content" v-html="bodyHtml" @click="handleCodeCopyClick"></div>
    </div>
  </div>
</template>

<style scoped>
/* 折叠态：透明无边框单行（融入工具卡风格的透明形态）。 */
.notice {
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-width: min(66%, 480px);
  border-radius: var(--r-md);
}

.notice__head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  width: fit-content;
  max-width: 100%;
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-small);
  color: var(--on-surface);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--r-md);
  text-align: left;
  cursor: pointer;
}

.notice__head:hover {
  background: var(--surface-c);
}

/* 展开态：浅底 + 边框（ocdroid CompletedTaskCard 规格）。 */
.notice--open {
  background: var(--surface-c);
  border: 1px solid var(--outline-variant);
}

.notice--open .notice__head {
  background: transparent;
  width: 100%;
}

.notice__icon {
  flex: none;
  color: var(--state-success-fg);
}

.notice__icon--notify {
  color: var(--on-surface-variant);
}

.notice__title {
  flex: none;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.notice__subtitle {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--on-surface-variant);
}

.notice__chevron {
  flex: none;
  color: var(--on-surface-variant);
  transition: transform 180ms ease-out;
}

.notice__chevron--open {
  transform: rotate(180deg);
}

.notice__body {
  padding: var(--sp-1) var(--sp-2) var(--sp-2);
}

.notice__md {
  font-size: var(--fs-small);
  line-height: 1.55;
  color: var(--on-surface);
}
</style>
