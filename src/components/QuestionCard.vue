<script setup lang="ts">
// q/p 卡片之一：pending question（mvp-plan §8 M2）。
// 纯展示 + 本地选择状态；应答/拒绝由父层经 emits 调 API（§6.1：directory 由
// 父层取 card.directory，本组件不涉及）。文本一律纯文本插值（Vue 模板转义），
// 不做 markdown——安全第一。
import { computed, ref, watch } from 'vue'
import type { QuestionEntry } from '../api/protocol'

const props = defineProps<{ card: QuestionEntry }>()

const emit = defineEmits<{
  reply: [answers: string[][]]
  reject: []
}>()

/** 每子问题选中 label 集（单选也存为集合，提交时取唯一元素）。 */
const selected = ref<Record<number, Set<string>>>({})

watch(
  () => props.card.id,
  () => {
    selected.value = {}
  },
)

function isSelected(qi: number, label: string): boolean {
  return selected.value[qi]?.has(label) ?? false
}

/** 单选：替换；多选：切换（multiple 为 Info 级语义，question.ts:23-33）。 */
function toggle(qi: number, label: string, multiple: boolean): void {
  const current = new Set(selected.value[qi] ?? [])
  if (multiple) {
    if (current.has(label)) {
      current.delete(label)
    } else {
      current.add(label)
    }
  } else {
    current.clear()
    current.add(label)
  }
  selected.value = { ...selected.value, [qi]: current }
}

/** 提交可用：每个子问题至少一项选中。 */
const canSubmit = computed(() => {
  const infos = props.card.questions
  if (infos.length === 0) return false
  return infos.every((_, i) => (selected.value[i]?.size ?? 0) > 0)
})

function onSubmit(): void {
  if (!canSubmit.value) return
  const answers = props.card.questions.map((_, i) => Array.from(selected.value[i] ?? []))
  emit('reply', answers)
}

function onReject(): void {
  emit('reject')
}
</script>

<template>
  <article class="qcard" data-testid="question-card">
    <header class="qcard-head">
      <span class="qcard-badge">提问</span>
      <span class="qcard-dir">{{ card.directory }}</span>
    </header>

    <fieldset v-for="(info, qi) in card.questions" :key="qi" class="qcard-field">
      <legend class="qcard-header">{{ info.header }}</legend>
      <p class="qcard-question">{{ info.question }}</p>
      <label
        v-for="opt in info.options"
        :key="opt.label"
        class="qcard-opt"
        :data-selected="isSelected(qi, opt.label)"
      >
        <input
          :type="info.multiple ? 'checkbox' : 'radio'"
          :name="`${card.id}-${qi}`"
          :value="opt.label"
          :checked="isSelected(qi, opt.label)"
          @change="toggle(qi, opt.label, info.multiple === true)"
        />
        <span class="qcard-opt-label">{{ opt.label }}</span>
        <span v-if="opt.description" class="qcard-opt-desc">{{ opt.description }}</span>
      </label>
    </fieldset>

    <footer class="qcard-actions">
      <button type="button" class="btn-primary" :disabled="!canSubmit" data-testid="q-submit" @click="onSubmit">
        提交回答
      </button>
      <button type="button" class="btn-danger" data-testid="q-reject" @click="onReject">拒绝</button>
    </footer>
  </article>
</template>

<style scoped>
.qcard {
  border: 1px solid var(--vp-border, #ccc);
  border-radius: 8px;
  padding: 0.75rem;
  margin: 0.5rem 0;
  background: var(--vp-bg, inherit);
}
.qcard-head {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin-bottom: 0.5rem;
}
.qcard-badge {
  font-size: 0.75rem;
  padding: 0.1rem 0.5rem;
  border-radius: 1rem;
  background: var(--vp-accent-soft, #eef);
  color: var(--vp-accent-text, inherit);
}
.qcard-dir {
  font-size: 0.75rem;
  opacity: 0.7;
  overflow: hidden;
  text-overflow: ellipsis;
}
.qcard-field {
  border: none;
  padding: 0;
  margin: 0.5rem 0;
}
.qcard-header {
  font-weight: 600;
  padding: 0;
}
.qcard-question {
  margin: 0.25rem 0 0.5rem;
  white-space: pre-wrap;
}
.qcard-opt {
  display: flex;
  gap: 0.4rem;
  align-items: baseline;
  padding: 0.2rem 0.4rem;
  border-radius: 4px;
  cursor: pointer;
}
.qcard-opt[data-selected='true'] {
  background: var(--vp-accent-soft, #eef);
}
.qcard-opt-desc {
  font-size: 0.8rem;
  opacity: 0.7;
}
.qcard-actions {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.5rem;
}
.btn-primary {
  background: var(--vp-accent, #369);
  color: var(--vp-accent-text, #fff);
  border: none;
  border-radius: 4px;
  padding: 0.3rem 0.8rem;
  cursor: pointer;
}
.btn-primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.btn-danger {
  background: transparent;
  border: 1px solid var(--vp-danger, #c33);
  color: var(--vp-danger, #c33);
  border-radius: 4px;
  padding: 0.3rem 0.8rem;
  cursor: pointer;
}
</style>
