<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import type { ActionInfo } from '../../api/contracts'
import { invokeAction } from '../../api/resources'
import { ApiError } from '../../api/transport'
import { errorCopy } from '../../api/errorCopy'
import { renderMarkdown } from '../../markdown/renderer'
import { useElapsedTimer } from '../../composables/useElapsedTimer'
import DialogShell from '../DialogShell.vue'

/**
 * 服务器操作 query 结果弹窗（交互修复）：生命周期独立于 ConnectionPopover——
 * 点击 query 项即关闭连接浮窗，由 LeftPane 挂载本弹窗自持查询状态。
 * epoch 防代次竞态（关闭/切换 action 后迟到响应不回写）；弹窗体内点击/选中文本
 * 不产生任何关闭（DialogShell 无 outside-click 行为），仅标题 X / scrim 外点 /
 * Escape 三种途径关闭。markdown 空判/形状不符 → 弹窗内联错误态（errorCopy
 * malformed 兜底文案，与 ActionsMenu showUnexpectedResultError 同型）。
 */
const props = defineProps<{
  open: boolean
  action: ActionInfo | null
}>()

const emit = defineEmits<{
  'request-close': []
}>()

interface QueryResult {
  html: string
  truncated: boolean
}

/** open/action 变化共同定义异步回写的有效代次。 */
const epoch = ref(0)
const invokePending = ref(false)
const result = ref<QueryResult | null>(null)
const errorMessage = ref('')
const { elapsedLabel } = useElapsedTimer(invokePending)

function showMalformedError(message: string): void {
  result.value = null
  errorMessage.value = errorCopy(new ApiError({
    kind: 'decode',
    endpoint: { method: 'POST', path: '/slimapi/action', url: '/slimapi/action?v=4' },
    issue: message,
  }))
}

async function runQuery(action: ActionInfo, runEpoch: number): Promise<void> {
  invokePending.value = true
  try {
    const response = await invokeAction(action.name, { confirm: false })
    if (runEpoch !== epoch.value) return
    if (response.kind !== 'query') {
      showMalformedError(`invoke action ${action.name} 响应类型与操作类型不一致`)
      return
    }
    // 空/缺失 markdown → 错误态（errorCopy malformed 兜底文案），不渲染空弹层。
    const markdown = response.markdown
    if (typeof markdown !== 'string' || markdown.trim() === '') {
      showMalformedError('invoke action query 响应无 markdown')
      return
    }
    result.value = { html: renderMarkdown(markdown), truncated: response.truncated === true }
  } catch (error) {
    if (runEpoch !== epoch.value) return
    result.value = null
    errorMessage.value = errorCopy(error)
  } finally {
    if (runEpoch === epoch.value) invokePending.value = false
  }
}

watch(
  () => [props.open, props.action] as const,
  ([open, action]) => {
    epoch.value++
    invokePending.value = false
    result.value = null
    errorMessage.value = ''
    if (open && action !== null && action.kind === 'query') void runQuery(action, epoch.value)
  },
  { immediate: true },
)

function requestClose(): void {
  emit('request-close')
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.open || event.key !== 'Escape') return
  event.preventDefault()
  requestClose()
}

window.addEventListener('keydown', onKeydown)
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <DialogShell
    :open="open"
    labelled-by="action-result-title"
    testid="action-result"
    :max-width="560"
    panel-class="action-result-dialog"
    @request-close="requestClose"
  >
    <template v-if="action">
      <header class="action-result-dialog__header">
        <h2 id="action-result-title" class="action-result-dialog__title">{{ action.name }}</h2>
        <button type="button" data-testid="action-result-close" aria-label="关闭结果" @click="requestClose">×</button>
      </header>
      <p v-if="errorMessage" class="action-result-dialog__error" data-testid="action-result-error">{{ errorMessage }}</p>
      <p v-else-if="invokePending" class="action-result-dialog__loading" data-testid="action-result-loading">
        <span class="spinner action-result-dialog__spinner" data-testid="action-loading-spinner" aria-hidden="true"></span>
        查询中…
        <span class="action-result-dialog__elapsed" data-testid="action-invoke-elapsed">{{ elapsedLabel }}</span>
      </p>
      <!-- renderer 输出已在聊天消息渲染链路复用（含样式白名单防护），信任其净化。 -->
      <div v-else-if="result" class="action-result-dialog__body" data-testid="action-result-body" v-html="result.html"></div>
      <p v-if="result?.truncated" class="action-result-dialog__truncated" data-testid="action-result-truncated">
        结果已截断
      </p>
    </template>
  </DialogShell>
</template>

<style scoped>
.action-result-dialog__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  margin-bottom: var(--sp-3);
}

.action-result-dialog__header button {
  padding: var(--sp-0) var(--sp-2);
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
}

.action-result-dialog__title {
  margin: 0;
  font-size: var(--fs-title);
  line-height: var(--lh-body);
}

.action-result-dialog__error {
  margin: 0;
  padding: var(--sp-2) 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-code);
}

.action-result-dialog__body {
  min-height: 0;
  overflow: auto;
  font-size: var(--fs-code);
  line-height: var(--lh-prose);
}

.action-result-dialog__loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  margin: 0;
  padding: var(--sp-4) 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-code);
  text-align: center;
}

/* R6.4：spinner 视觉（边框配色/旋转/降级）统一走全局 .spinner（style.css），此处仅留尺寸覆盖。 */
.action-result-dialog__spinner {
  width: 14px;
  height: 14px;
}

.action-result-dialog__elapsed {
  font-variant-numeric: tabular-nums;
}

.action-result-dialog__truncated {
  margin: var(--sp-2) 0 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  text-align: center;
}
</style>

<!-- 面板级布局经 panelClass 挂在 DialogShell 面板元素上——非 scoped 块（类名唯一，无全局碰撞面，FolderPickerDialog 同型做法）。 -->
<style>
.action-result-dialog {
  display: flex;
  flex-direction: column;
  width: min(100%, 560px);
  max-height: min(70vh, 680px);
}
</style>
