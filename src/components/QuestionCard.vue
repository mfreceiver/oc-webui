<script setup lang="ts">
// q/p 卡片之一：pending question（MVP plan §8 M2）。
// 纯展示 + 本地选择状态；应答/拒绝由父层经 emits 调 API（§6.1：directory 由
// 父层取 card.directory，本组件不涉及）。文本一律纯文本插值（Vue 模板转义），
// 不做 markdown——安全第一。
// F4（rev-sgpt M2 终审）：disabled prop——该卡写动作在途（父层 pendingActions
// 门闩命中）时禁用全部输入/按钮，防双击重复写。
// N2（rev-sgpt M2 复审）：error prop——该卡动作失败文案，紧贴动作区展示
// （warn 色，复用全局 --warn 变量）；成功或卡片消失即清除。
import { computed, ref, watch } from 'vue'
import type { QuestionEntry } from '../api/protocol'
import { directoryColor } from '../composables/useDirectoryColor'
import { IconExpandMore } from './chat/icons'

const props = defineProps<{ card: QuestionEntry; disabled?: boolean; error?: string }>()

const emit = defineEmits<{
  reply: [answers: string[][]]
  reject: []
}>()

/** 每子问题选中 label 集（单选也存为集合，提交时取唯一元素）。 */
const selected = ref<Record<number, Set<string>>>({})

/** 批次 A2：独立 custom 勾选状态——与 selected 并列，不再混用。 */
const customSelected = ref<Record<number, boolean>>({})

/** F5：custom 子问题的自由文本（`Record<子问题下标, 文本>`）。schema 缺省
 * custom=true（question.ts:27-30 "default: true"）；仅显式 false 关闭。上游允许
 * 在 label 之外输入自定义答案（answers 语义 :41-46 —— 自由文本作为该子问题
 * label 数组里的一个字符串条目）。 */
const customText = ref<Record<number, string>>({})

const collapsed = ref(false)
const questionTitle = computed(() => props.card.questions[0]?.header?.trim() || '提问')
const questionPreview = computed(() => {
  const first = props.card.questions[0]?.question?.split(/\r?\n/, 1)[0]?.trim()
  return first || questionTitle.value
})
const questionStyle = computed(() => {
  const directory = props.card.directory?.trim()
  return directory ? { '--question-accent': directoryColor(directory) } : undefined
})

watch(
  () => props.card.id,
  () => {
    selected.value = {}
    customSelected.value = {}
    customText.value = {}
    collapsed.value = false
  },
)

function isSelected(qi: number, label: string): boolean {
  return selected.value[qi]?.has(label) ?? false
}

/** 单选：替换+互斥custom；多选：切换（multiple 为 Info 级语义，question.ts:23-33）。
 *  选 listed → 取消 custom 勾选并清空文本。 */
function toggle(qi: number, label: string, multiple: boolean): void {
  if (props.disabled) return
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
    // 单选互斥：选 listed 取消 custom 勾选并清空文本
    if (customSelected.value[qi]) {
      customSelected.value = { ...customSelected.value, [qi]: false }
    }
    if ((customText.value[qi] ?? '') !== '') {
      customText.value = { ...customText.value, [qi]: '' }
    }
  }
  selected.value = { ...selected.value, [qi]: current }
}

/** 切换 custom 勾选（radio/checkbox @change）。 */
function toggleCustom(qi: number, multiple: boolean): void {
  if (props.disabled) return
  const newVal = !(customSelected.value[qi] ?? false)
  customSelected.value = { ...customSelected.value, [qi]: newVal }
  if (!newVal) {
    // 取消勾选 → 清空文本
    customText.value = { ...customText.value, [qi]: '' }
  }
  if (!multiple && newVal) {
    // 单选互斥：勾 custom → 清 listed
    selected.value = { ...selected.value, [qi]: new Set() }
  }
}

function handleCustomInput(e: Event, qi: number, multiple: boolean): void {
  if (props.disabled) return
  const val = (e.target as HTMLInputElement).value
  customText.value = { ...customText.value, [qi]: val }
  if (!customSelected.value[qi]) {
    customSelected.value = { ...customSelected.value, [qi]: true }
    if (!multiple) {
      selected.value = { ...selected.value, [qi]: new Set() }
    }
  }
}

/** 稳定 id：custom selector 的显式 id/for 分离，避免 label 嵌套双控件。 */
function customCheckId(qi: number): string {
  return `q-custom-check-${props.card.id}-${qi}`
}

/** 指针 click 激活 custom：仅 click（非 focus）时勾选；disabled 下不改状态。 */
function onCustomTextClick(qi: number, multiple: boolean): void {
  if (props.disabled) return
  if (!customSelected.value[qi]) {
    customSelected.value = { ...customSelected.value, [qi]: true }
    if (!multiple) {
      selected.value = { ...selected.value, [qi]: new Set() }
    }
  }
}

/** 整行空白区域 click 激活 custom：用事件目标过滤，避免拦截 selector/label/文本输入自身。
 *  second-round: padding/gap 空白处 click 激活；selector 已勾选时点击 selector 仍能取消不回弹。 */
function onCustomRowClick(qi: number, multiple: boolean, e: MouseEvent): void {
  if (props.disabled) return
  const target = e.target as HTMLElement
  if (target.closest('input') || target.closest('label')) return
  if (!customSelected.value[qi]) {
    customSelected.value = { ...customSelected.value, [qi]: true }
    if (!multiple) {
      selected.value = { ...selected.value, [qi]: new Set() }
    }
  }
}

/** 子问题已作答：hasListedSelection || (customSelected && text.trim() !== '')。 */
function isAnswered(qi: number): boolean {
  if ((selected.value[qi]?.size ?? 0) > 0) return true
  const info = props.card.questions[qi]
  if (info?.custom === false) return false
  return customSelected.value[qi] === true && (customText.value[qi] ?? '').trim() !== ''
}

/** 提交可用：每个子问题已作答。 */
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
  // 批次 A2 变更：custom 文本仅当勾选且非空时加入；与 listed label 同名去重。
  const answers = props.card.questions.map((info, i) => {
    const labels = Array.from(selected.value[i] ?? [])
    const isCustomChecked = info.custom !== false && customSelected.value[i] === true
    const text = isCustomChecked ? (customText.value[i] ?? '').trim() : ''
    if (text === '') return labels
    // 同名去重：不产生 ['foo','foo']
    if (labels.includes(text)) return labels
    return [...labels, text]
  })
  emit('reply', answers)
}

function onReject(): void {
  if (props.disabled) return // F4：同上
  emit('reject')
}

function toggleCollapsed(): void {
  collapsed.value = !collapsed.value
}
</script>

<template>
  <article class="qcard" data-testid="question-card" :style="questionStyle">
    <header class="qcard-head">
      <span class="qcard-badge">提问</span>
      <span class="qcard-title">{{ questionTitle }}</span>
      <span class="qcard-dir">{{ card.directory }}</span>
      <button
        type="button"
        class="qcard-collapse-toggle"
        data-testid="question-collapse-toggle"
        :class="{ 'qcard-collapse-toggle--collapsed': collapsed }"
        :aria-label="collapsed ? '展开提问框' : '折叠提问框'"
        :aria-expanded="!collapsed"
        :title="collapsed ? '展开提问框' : '折叠提问框'"
        @click="toggleCollapsed"
      >
        <IconExpandMore :size="16" />
      </button>
    </header>

    <div v-if="collapsed" class="qcard-collapsed-bar" data-testid="question-collapsed-bar">
      <span>{{ questionPreview }}</span>
    </div>

    <Transition name="question-collapse">
      <div v-if="!collapsed" class="qcard__body" data-testid="question-card-body">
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
      <!-- 批次 A2+缺陷2修复：custom 行用显式稳定 id/for 分离 selector label，避免 label 嵌套双控件；文本框仅指针 click 激活 -->
      <!-- second-round：受控 :value + 统一 input handler（disabled 不泄漏）；整行空白 click 激活 -->
      <div
        v-if="info.custom !== false"
        class="qcard-opt"
        :data-selected="customSelected[qi] === true"
        :data-testid="`q-custom-row-${qi}`"
        @click="onCustomRowClick(qi, info.multiple === true, $event)"
      >
        <input
          :id="customCheckId(qi)"
          :type="info.multiple ? 'checkbox' : 'radio'"
          :name="`${card.id}-${qi}`"
          :checked="customSelected[qi] === true"
          :disabled="props.disabled"
          @change="toggleCustom(qi, info.multiple === true)"
        />
        <label :for="customCheckId(qi)" class="qcard-opt-label">自定义</label>
        <input
          :value="customText[qi] ?? ''"
          class="qcard-custom-inline"
          type="text"
          :data-testid="`q-custom-${qi}`"
          placeholder="自定义回答"
          :disabled="props.disabled"
          @input="handleCustomInput($event, qi, info.multiple === true)"
          @click="onCustomTextClick(qi, info.multiple === true)"
        />
      </div>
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
      </div>
    </Transition>
  </article>
</template>

<style scoped>
.qcard {
  border: 1px solid var(--question-accent, var(--outline));
  border-radius: var(--r-md);
  padding: 0.75rem;
  margin: 0.5rem 0;
  background: inherit;
}
.qcard-head {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin-bottom: 0.5rem;
}
.qcard-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-small);
  font-weight: var(--fw-semibold);
}
.qcard-badge {
  font-size: var(--fs-caption);
  padding: 0.1rem 0.5rem;
  border-radius: var(--r-pill);
  background: var(--primary-container);
  color: var(--on-primary-container);
}
.qcard-dir {
  min-width: 0;
  flex: 1;
  font-size: var(--fs-caption);
  opacity: 0.7;
  overflow: hidden;
  text-overflow: ellipsis;
}
.qcard-collapse-toggle {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: var(--icon-sm);
  height: var(--icon-sm);
  color: var(--on-surface-variant);
  border-radius: var(--r-pill);
}
.qcard-collapse-toggle:hover {
  color: var(--on-surface);
  background: var(--surface-c-high);
}
.qcard-collapse-toggle:focus-visible {
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}
.qcard-collapse-toggle--collapsed svg {
  transform: rotate(180deg);
}
.qcard-collapsed-bar {
  overflow: hidden;
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.qcard__body {
  max-height: 1200px;
  overflow: hidden;
  opacity: 1;
  transition: max-height 180ms ease, opacity 180ms ease;
}
.question-collapse-enter-active,
.question-collapse-leave-active {
  overflow: hidden;
}
.question-collapse-enter-from,
.question-collapse-leave-to {
  max-height: 0;
  opacity: 0;
}
.qcard-field {
  border: none;
  padding: 0;
  margin: 0.5rem 0;
}
.qcard-header {
  font-weight: var(--fw-semibold);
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
  border-radius: var(--r-xs);
  cursor: pointer;
}
.qcard-opt input[type='radio'],
.qcard-opt input[type='checkbox'] {
  accent-color: var(--primary);
}
.qcard-opt[data-selected='true'] {
  background: var(--primary-container);
  color: var(--on-primary-container);
}
.qcard-opt-desc {
  font-size: var(--fs-small);
  opacity: 0.7;
}
.qcard-custom-inline {
  flex: 1;
  min-width: 100px;
  padding: 0.15rem 0.4rem;
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-sm);
  font-size: var(--fs-code);
}
.qcard-actions {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.5rem;
}
.qcard-error {
  margin: 0.5rem 0 0;
  font-size: var(--fs-small);
  color: var(--state-warning-fg);
  white-space: pre-wrap;
}
.btn-primary {
  background: var(--primary);
  color: var(--on-primary);
  border: none;
  border-radius: var(--r-md);
  height: 36px;
  padding: 0 1rem;
  cursor: pointer;
}
.btn-primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.btn-danger {
  background: var(--error);
  color: var(--on-error);
  border: none;
  border-radius: var(--r-md);
  height: 36px;
  padding: 0 1rem;
  cursor: pointer;
}
.btn-danger:disabled,
.qcard-custom-inline:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
@media (prefers-reduced-motion: reduce) {
  .qcard__body {
    transition: none;
  }
}
</style>
