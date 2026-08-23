<script setup lang="ts">
// v5 原语：表单式动作卡壳（Question/Permission 卡语义）。
// 视觉对齐 action-cards.css .qa-* 与 QuestionCard .qcard：
// header = 徽标（primary-container 药丸）+ 标题（semibold 截断）+ meta（目录等，
// 行内弹性占位）；body 槽承载表单；error 为 warn 色纯文本（模板转义）；
// footer 槽为动作区（flex + gap，对齐 .qa-actions）。
const props = withDefaults(
  defineProps<{
    title: string
    /** 徽标文案（如「提问」「权限」）。 */
    badge?: string
    /** 行尾元信息（如目录路径）。 */
    meta?: string
    /** 动作失败文案，紧贴动作区展示。 */
    error?: string
  }>(),
  { badge: undefined, meta: undefined, error: undefined },
)
</script>

<template>
  <article class="action-card" data-testid="action-card">
    <header class="action-card__header">
      <span v-if="props.badge" class="action-card__badge" data-testid="action-card-badge">
        {{ props.badge }}
      </span>
      <span class="action-card__title truncate-single" data-testid="action-card-title">
        {{ props.title }}
      </span>
      <span
        v-if="props.meta"
        class="action-card__meta truncate-single"
        data-testid="action-card-meta"
      >
        {{ props.meta }}
      </span>
    </header>

    <div class="action-card__body" data-testid="action-card-body">
      <slot />
    </div>

    <p
      v-if="props.error"
      class="action-card__error"
      role="alert"
      data-testid="action-card-error"
    >
      {{ props.error }}
    </p>

    <footer v-if="$slots.footer" class="action-card__footer" data-testid="action-card-footer">
      <slot name="footer" />
    </footer>
  </article>
</template>

<style scoped>
.action-card {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  padding: var(--sp-3);
}

.action-card__header {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-bottom: var(--sp-2);
}

.action-card__badge {
  flex: none;
  padding: var(--sp-0) var(--sp-2);
  border-radius: var(--r-pill);
  background: var(--primary-container);
  color: var(--on-primary-container);
  font-size: var(--fs-caption);
  line-height: var(--lh-body);
}

.action-card__title {
  flex: none;
  max-width: 60%;
  font-size: var(--fs-small);
  font-weight: var(--fw-semibold);
  color: var(--on-surface);
}

.action-card__meta {
  flex: 1;
  min-width: 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-caption);
}

.action-card__error {
  margin: var(--sp-2) 0 0;
  color: var(--state-warning-fg);
  font-size: var(--fs-small);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.action-card__footer {
  display: flex;
  gap: var(--sp-2);
  margin-top: var(--sp-2);
}
</style>
