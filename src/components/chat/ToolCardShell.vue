<script setup lang="ts">
// M4B（docs/archive/m4-plan.md §3）：工具卡片统一外壳——icon + title + 状态徽标 + chevron +
// 折叠 preview / 展开 detail 双区。
// Lane F1：升级为唯一卡片基座：
//   - status 四态字面量 'success'|'error'|'running'|'pending'
//   - interactive 形态（button 根节点）
// UX Batch D T4（#3+#10）：
//   - 折叠态：副标题/preview 并入 head 行（title flex-shrink:0 不截断；
//     subtitle/preview flex:1 单行截断 + 弱化色）
//   - #detail：展开态详情区；无插槽时回退默认插槽
//   - title 恒定单行截断（不再两态切换换行）；两态均填满正文列；
//     chevron 在 head 内唯一（margin-left:auto）
import type { Component } from 'vue'
import { computed } from 'vue'
import { IconCheckCircle, IconChevronRight } from './icons'

type ToolIcon = Component | string
const props = withDefaults(
  defineProps<{
    icon: ToolIcon
    title: string
    subtitle?: string
    /** 四态徽标。 */
    status?: 'success' | 'error' | 'running' | 'pending' | null
    /** 状态徽标文字开关：false 时运行中/完成退化为纯图标（spinner/✓），
     * 失败（✗ 失败）与待运行文字恒保留（错误反馈不丢）。缺省 true（旧消费者
     * SubAgentCard/FrameworkNoticeCard 零改动契约）。 */
    statusText?: boolean
    expanded?: boolean
    chevron?: boolean
    /** interactive 形态：根节点渲染 <button>，emit select。 */
    interactive?: boolean
    disabled?: boolean
  }>(),
  {
    subtitle: '', status: null, statusText: true, expanded: false, chevron: false,
    interactive: false, disabled: false,
  },
)

const emit = defineEmits<{ select: [] }>()

const STATUS_LABELS: Record<string, string> = {
  pending: '待运行',
  running: '运行中',
  error: '失败',
  success: '完成',
}

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status
}

/** 需求（tool card 不显示「运行中/已完成」文字）：文字仅 statusText 开启时渲染；
 * 失败/待运行文字恒渲染（错误反馈不能丢）。图标/spinner 恒渲染，徽标容器不空。 */
const showStatusText = computed(
  () => props.statusText || props.status === 'error' || props.status === 'pending',
)

function onClick(): void {
  if (props.interactive && !props.disabled) {
    emit('select')
  }
}
</script>

<template>
  <component
    :is="interactive ? 'button' : 'div'"
    class="tool-card"
    :class="{
      'tool-card--collapsed': !expanded,
      'tool-card--expanded': expanded,
      'tool-card--interactive': interactive,
    }"
    data-testid="tool-card"
    :data-expanded="expanded ? 'true' : 'false'"
    :disabled="interactive ? disabled : undefined"
    :aria-expanded="interactive ? expanded : undefined"
    @click="onClick"
  >
    <div class="tool-card__head">
      <span class="tool-card__icon tool-card__icon--fixed" aria-hidden="true">
        <component v-if="typeof icon !== 'string'" :is="icon" :size="14" />
        <template v-else>{{ icon }}</template>
      </span>
      <span class="tool-card__title truncate-single" data-testid="tool-card-title">{{ title }}</span>
      <!-- 折叠态：副标题/preview 并入 head 行，单行截断。 -->
      <template v-if="!expanded && ($slots.preview || subtitle)">
        <span v-if="$slots.preview" class="tool-card__head-subtitle truncate-single" data-testid="tool-card-preview">
          <slot name="preview" />
        </span>
        <span v-else class="tool-card__head-subtitle truncate-single" data-testid="tool-card-subtitle" :title="subtitle">{{ subtitle }}</span>
      </template>
      <span v-if="$slots.meta" class="tool-card__meta" data-testid="tool-card-meta">
        <slot name="meta" />
      </span>
      <span
        v-if="status"
        class="tool-card__status"
        :class="`tool-card__status--${status}`"
        data-testid="tool-card-status"
        :aria-label="showStatusText ? undefined : statusLabel(status)"
      >
        <IconCheckCircle v-if="status === 'success'" :size="12" />
        <span v-else-if="status === 'running'" class="spinner" aria-hidden="true"></span>
        <span v-else-if="status === 'error'" class="tool-card__status-x" aria-hidden="true">✗</span>
        <span v-else-if="status === 'pending'" class="tool-card__status-dot" aria-hidden="true"></span>
        <!-- 前导空格显式拼接：template 包裹后 condense 会丢弃元素间空白文本节点。 -->
        <template v-if="showStatusText">{{ ' ' + statusLabel(status) }}</template></span
      >
      <!-- Wave 3 F4：Material `chevron_right`，展开态 CSS 旋转 90°（朝下）。 -->
      <IconChevronRight v-if="chevron" class="tool-card__chevron" :size="14" />
    </div>
    <!-- T4：展开态详情区——#detail 插槽优先，fallback 渲染默认插槽。 -->
    <div
      v-if="expanded && ($slots.detail || $slots.default)"
      class="tool-card__detail"
      data-testid="tool-card-detail"
    >
      <slot v-if="$slots.detail" name="detail" />
      <slot v-else />
    </div>
  </component>
</template>

<style scoped>
/* 所有工具类条目共用：清晰边界、低对比容器与固定信息头。 */
.tool-card {
  width: 100%;
  /* 白色卡面（用户：卡片不再需要透明，不透 hash 底色）。 */
  background: var(--surface);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  padding: var(--sp-2) var(--sp-3);
  color: var(--on-surface);
  text-align: left;
  font-size: inherit;
  font-family: inherit;
  cursor: default;
  transition: background var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out);
}
.tool-card--collapsed { width: 100%; }
.tool-card--expanded { width: 100%; }
.tool-card--expanded {
  background: var(--surface);
  border-color: var(--outline);
}
.tool-card--interactive {
  cursor: pointer;
}
.tool-card--interactive:hover {
  background: var(--surface-c);
  /* B3：hover 浮起 + 边框加深（0.94 份额保持 outline-variant 主导） */
  box-shadow: var(--elev-1);
  border-color: color-mix(in srgb, var(--outline-variant) 94%, var(--on-surface));
}
.tool-card--interactive:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}
.tool-card--interactive:disabled {
  cursor: default;
  opacity: var(--opacity-disabled);
}
/* head 恒定单行 24px（紧凑版）——标题恒单行截断，展开只换 body 不再重排 head。 */
.tool-card__head {
  display: flex;
  align-items: center;
  height: 24px;
  gap: var(--sp-2);
  min-width: 0;
}
.tool-card__icon {
  flex: 0 0 var(--icon-xs);
  width: var(--icon-xs);
  height: var(--icon-xs);
  align-self: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}
.tool-card__title {
  flex-shrink: 0;
  font-size: var(--fs-code);
  font-weight: var(--fw-semibold);
}

/* 折叠态副标题（或 #preview 插槽）——在 head 行内单行截断，弱化颜色。 */
.tool-card__head-subtitle {
  flex: 1;
  min-width: 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-code);
}

.tool-card__meta {
  flex: none;
  font-size: var(--fs-caption);
}
.tool-card__status {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-caption);
  padding: var(--sp-0) var(--sp-2);
  border-radius: var(--r-pill);
  background: var(--surface-c-high);
  color: var(--on-surface-variant);
}
.tool-card__status--running { color: var(--state-warning-fg); }
.tool-card__status--error {
  color: var(--on-error-container);
  background: var(--error-container);
}
.tool-card__status--success { color: var(--state-success-fg); }
.tool-card__status--pending { color: var(--on-surface-variant); }
.tool-card__status :deep(svg) { flex: none; }
.tool-card__status-x { font-size: var(--fs-caption); }
.tool-card__status-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}
.tool-card__chevron {
  flex: none;
  margin-left: auto;
  color: var(--on-surface-variant);
  transition: transform var(--dur-base) ease-out;
}
.tool-card--expanded .tool-card__chevron { transform: rotate(90deg); }
/* T4：展开详情区（折叠态 preview 已并入 head 行）。 */
.tool-card__detail {
  margin-top: var(--sp-1);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  display: grid;
  gap: var(--sp-0);
  min-width: 0;
}
</style>
