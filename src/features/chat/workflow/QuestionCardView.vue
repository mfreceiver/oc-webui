<script setup lang="ts">
import { computed, inject, reactive } from 'vue'
import type { QuestionInfo } from '../../../api/contracts'
import type { WorkflowRequest } from '../../../state/domain'
import ActionCard from '../../../ui/cards/ActionCard.vue'
import { WORKSPACE_CONTROLLERS } from '../../workspace/useWorkspaceControllers'

const props = defineProps<{ requestKey: string }>()
const workspace = inject(WORKSPACE_CONTROLLERS)
if (workspace === undefined) throw new Error('QuestionCardView requires WorkspaceControllers')
const workflow = workspace.workflow

const request = computed<Extract<WorkflowRequest, { kind: 'question' }> | null>(() => {
  const value = workflow.snapshot.value.requests[props.requestKey]
  return value?.kind === 'question' && value.status !== 'resolved' ? value : null
})
const selected = reactive<Record<number, string[]>>({})
const custom = reactive<Record<number, string>>({})
const resolving = computed(() => request.value?.status === 'resolving')

function selectedFor(index: number): string[] {
  return selected[index] ?? []
}

function setOption(index: number, question: QuestionInfo, label: string, checked: boolean): void {
  if (question.multiple === true) {
    const values = new Set(selectedFor(index))
    if (checked) values.add(label); else values.delete(label)
    selected[index] = [...values]
    return
  }
  selected[index] = checked ? [label] : []
  if (checked) custom[index] = ''
}

function setCustom(index: number, question: QuestionInfo, value: string): void {
  custom[index] = value
  if (question.multiple !== true && value.trim() !== '') selected[index] = []
}

function answerFor(index: number): string[] {
  const values = [...selectedFor(index)]
  const text = custom[index]?.trim() ?? ''
  if (text !== '' && !values.includes(text)) values.push(text)
  return values
}

const answers = computed(() => request.value?.entry.questions.map((_, index) => answerFor(index)) ?? [])
const canReply = computed(() => answers.value.length > 0 && answers.value.every((answer) => answer.length > 0))

async function reply(): Promise<void> {
  const current = request.value
  if (current === null || !canReply.value || resolving.value) return
  try { await workflow.replyQuestion(current.directory, current.id, answers.value) } catch { /* store exposes failure */ }
}

async function reject(): Promise<void> {
  const current = request.value
  if (current === null || resolving.value) return
  try { await workflow.rejectQuestion(current.directory, current.id) } catch { /* store exposes failure */ }
}
</script>

<template>
  <ActionCard
    v-if="request"
    class="qa-card"
    data-testid="question-card"
    :title="request.entry.tool?.callID || '需要你的回答'"
    badge="提问"
    :meta="request.directory"
    v-bind="request.error === null ? {} : { error: request.error }"
  >
    <fieldset
      v-for="(question, questionIndex) in request.entry.questions"
      :key="questionIndex"
      class="qa-question"
      :disabled="resolving"
    >
      <legend class="qa-question__title">
        <span v-if="question.header" class="qa-question__header">{{ question.header }}</span>
        {{ question.question }}
      </legend>
      <label v-for="option in question.options" :key="option.label" class="qa-option">
        <input
          :type="question.multiple === true ? 'checkbox' : 'radio'"
          :name="`question-${request.id}-${questionIndex}`"
          :checked="selectedFor(questionIndex).includes(option.label)"
          :data-testid="`question-option-${questionIndex}-${question.options.indexOf(option)}`"
          @change="setOption(questionIndex, question, option.label, ($event.target as HTMLInputElement).checked)"
        />
        <span><strong>{{ option.label }}</strong><small v-if="option.description">{{ option.description }}</small></span>
      </label>
      <textarea
        v-if="question.custom !== false"
        :value="custom[questionIndex] ?? ''"
        class="qa-custom"
        rows="1"
        placeholder="输入其他答案…"
        :data-testid="`question-custom-${questionIndex}`"
        @input="setCustom(questionIndex, question, ($event.target as HTMLTextAreaElement).value)"
      />
    </fieldset>
    <template #footer>
      <button type="button" class="qa-button qa-button--primary" data-testid="question-reply" :disabled="!canReply || resolving" @click="reply">
        {{ resolving ? '提交中…' : '回复' }}
      </button>
      <button type="button" class="qa-button" data-testid="question-reject" :disabled="resolving" @click="reject">拒绝</button>
    </template>
  </ActionCard>
</template>

<style scoped>
.qa-card { width: 100%; }
.qa-question { display: grid; gap: var(--sp-2); margin: 0; padding: 0; border: 0; }
.qa-question + .qa-question { margin-top: var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--outline-variant); }
.qa-question__title { margin-bottom: var(--sp-1); color: var(--on-surface); font-size: var(--fs-body); font-weight: var(--fw-semibold); }
.qa-question__header { margin-right: var(--sp-2); color: var(--primary); font-size: var(--fs-caption); }
.qa-option { display: flex; align-items: start; gap: var(--sp-2); padding: var(--sp-2); border-radius: var(--r-md); cursor: pointer; }
.qa-option:hover { background: var(--surface-hover); }
.qa-option span { display: grid; gap: var(--sp-0); }
.qa-option small { color: var(--on-surface-variant); }
.qa-custom { field-sizing: content; min-height: var(--control-height); max-height: 140px; resize: none; padding: var(--sp-2); border: 1px solid var(--outline-variant); border-radius: var(--r-md); background: var(--surface); color: var(--on-surface); font: inherit; }
.qa-button { min-height: var(--control-height); padding: 0 var(--sp-3); border: 1px solid var(--outline-variant); border-radius: var(--r-md); background: var(--surface); color: var(--on-surface); cursor: pointer; }
.qa-button--primary { border-color: transparent; background: var(--primary); color: var(--on-primary); }
.qa-button:disabled { opacity: var(--opacity-disabled); cursor: default; }
</style>
