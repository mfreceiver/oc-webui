<script setup lang="ts">
// q/p 卡片之一：pending question（mvp-plan §8 M2）。
// 纯展示 + 本地选择状态；应答/拒绝由父层经 emits 调 API（§6.1：directory 由
// 父层取 card.directory，本组件不涉及）。文本一律纯文本插值（Vue 模板转义），
// 不做 markdown——安全第一。
// F4（rev-sgpt M2 终审）：disabled prop——该卡写动作在途（父层 pendingActions
// 门闩命中）时禁用全部输入/按钮，防双击重复写。
// N2（rev-sgpt M2 复审）：error prop——该卡动作失败文案，紧贴动作区展示
// （warn 色，复用全局 --warn 变量）；成功或卡片消失即清除。
import { computed, ref, watch } from 'vue'
import type { QuestionEntry } from '../api/protocol'

const props = defineProps<{ card: QuestionEntry; disabled?: boolean; error?: string }>()

const emit = defineEmits<{
  reply: [answers: string[][]]
  reject: []
}>()

/** 每子问题选中 label 集（单选也存为集合，提交时取唯一元素）。 */
const selected = ref<Record<number, Set<string>>>({})

/** F5：custom 子问题的自由文本（`Record<子问题下标, 文本>`）。schema 缺省
 * custom=true（question.ts:27-30 "default: true"）；仅显式 false 关闭。上游允许
 * 在 label 之外输入自定义答案（answers 语义 :41-46 —— 自由文本作为该子问题
 * label 数组里的一个字符串条目）。 */
const customText = ref<Record<number, string>>({})

watch(
  () => props.card.id,
  () => {
    selected.value = {}
    customText.value = {}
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

/** 子问题已作答：≥1 选中，或 custom 已填非空白文本。 */
function isAnswered(qi: number): boolean {
  if ((selected.value[qi]?.size ?? 0) > 0) return true
  const info = props.card.questions[qi]
  // schema question.ts:27-30：custom "default: true"——缺省即允许自定义答案，仅显式 false 关闭。
  if (info?.custom !== false) {
    return (customText.value[qi] ?? '').trim() !== ''
  }
  return false
}

/** 提交可用：每个子问题已作答（选项或 custom 文本）。 */
const canSubmit = computed(() => {
  const infos = props.card.questions
  if (infos.length === 0) return false
  return infos.every((_, i) => isAnswered(i))
})

function onSubmit(): void {
  if (props.disabled) return // F4：在途写动作——丢弃（双保险，防绕过 disabled 属性的程序化触发）
  if (!canSubmit.value) return
  // answers[i] = 该子问题选中 label 数组；custom 文本作为数组内追加条目
  // （question.ts:41-46 Reply.answers "each answer is an array of selected labels"）。
  const answers = props.card.questions.map((info, i) => {
    const labels = Array.from(selected.value[i] ?? [])
    const text = info.custom !== false ? (customText.value[i] ?? '').trim() : ''
    return text === '' ? labels : [...labels, text]
  })
  emit('reply', answers)
}

function onReject(): void {
  if (props.disabled) return // F4：同上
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
          :disabled="props.disabled"
          @change="toggle(qi, opt.label, info.multiple === true)"
        />
        <span class="qcard-opt-label">{{ opt.label }}</span>
        <span v-if="opt.description" class="qcard-opt-desc">{{ opt.description }}</span>
      </label>
      <input
        v-if="info.custom !== false"
        v-model="customText[qi]"
        class="qcard-custom"
        type="text"
        :data-testid="`q-custom-${qi}`"
        placeholder="自定义回答"
        :disabled="props.disabled"
      />
    </fieldset>

    <p v-if="props.error" class="qcard-error" data-testid="card-action-error">{{ props.error }}</p>

    <footer class="qcard-actions">
      <button
        type="button"
        class="btn-primary"
        :disabled="!canSubmit || props.disabled"
        data-testid="q-submit"
        @click="onSubmit"
      >
        提交回答
      </button>
      <button
        type="button"
        class="btn-danger"
        :disabled="props.disabled"
        data-testid="q-reject"
        @click="onReject"
      >
        拒绝
      </button>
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
.qcard-custom {
  display: block;
  margin-top: 0.4rem;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--vp-border, #ccc);
  border-radius: 4px;
}
.qcard-actions {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.5rem;
}
.qcard-error {
  margin: 0.5rem 0 0;
  font-size: 0.85rem;
  color: var(--warn, #b8860b);
  white-space: pre-wrap;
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
.btn-danger:disabled,
.qcard-custom:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
