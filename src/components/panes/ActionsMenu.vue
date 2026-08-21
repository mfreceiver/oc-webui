<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ActionCatalog, ActionInfo } from '../../api/protocol'
import { getActions, invokeAction } from '../../api/endpoints'
import { ApiError } from '../../api/client'
import { errorCopy } from '../../api/errorCopy'
import { renderMarkdown } from '../../markdown/renderer'
import { useElapsedTimer } from '../../composables/useElapsedTimer'
import DialogShell from '../DialogShell.vue'
import { IconDescription, IconTerminal } from '../chat/icons'

/**
 * T9（ux-batch-d #5）：logo 服务器操作菜单——打开即拉 ActionCatalog（无缓存），
 * exec/query 经 invokeAction 执行；所有 exec 走独立确认模态；query 结果用既有 markdown
 * renderer 渲染弹层；invoke 错误经 errorCopy（action 契约族文案）toast 上抛。
 * 作为连接浮层的下半部分内嵌；确认和结果仍各自使用 DialogShell Teleport。
 */
const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  toast: [message: string, variant?: 'info' | 'success' | 'warning' | 'error']
}>()

type MenuState = 'idle' | 'loading' | 'error' | 'ready'

const state = ref<MenuState>('idle')
const catalog = ref<ActionCatalog | null>(null)
const errorMessage = ref('')
/** catalog 拉取失败可重试；query 结果 malformed 不可重试（文案态）。 */
const errorRetryable = ref(true)
const invokePending = ref(false)
/** 打开周期和操作选择共同定义异步回写的有效代次。 */
const requestEpoch = ref(0)
const confirmPending = ref<ActionInfo | null>(null)
const resultLayer = ref<{ actionName: string; html: string | null; truncated: boolean } | null>(null)
const modalRequestPending = computed(
  () =>
    invokePending.value &&
    (confirmPending.value !== null || (resultLayer.value !== null && resultLayer.value.html === null)),
)
const { elapsedLabel } = useElapsedTimer(modalRequestPending)

/** 每次打开重拉（无缓存）；关闭即重置全部状态。 */
async function loadCatalog(epoch = requestEpoch.value): Promise<void> {
  state.value = 'loading'
  errorRetryable.value = true
  try {
    const nextCatalog = await getActions()
    if (epoch !== requestEpoch.value) return
    catalog.value = nextCatalog
    state.value = 'ready'
  } catch (error) {
    if (epoch !== requestEpoch.value) return
    errorMessage.value = errorCopy(error)
    state.value = 'error'
  }
}

function reset(): void {
  state.value = 'idle'
  catalog.value = null
  errorMessage.value = ''
  errorRetryable.value = true
  invokePending.value = false
  confirmPending.value = null
  resultLayer.value = null
}

watch(
  () => props.open,
  async (open) => {
    requestEpoch.value++
    reset()
    if (!open) return
    await nextTick()
    void loadCatalog(requestEpoch.value)
  },
  { immediate: true },
)

/** T9-C5：in-flight 门——invoke 进行中拒绝新的选择（列表项同步 disabled）。 */
function choose(action: ActionInfo): void {
  if (invokePending.value) return
  requestEpoch.value++
  if (action.kind === 'query') {
    resultLayer.value = { actionName: action.name, html: null, truncated: false }
    void runInvoke(action, false)
    return
  }
  confirmPending.value = action
}

function cancelConfirm(): void {
  if (invokePending.value) return
  confirmPending.value = null
}

function closeResult(): void {
  requestEpoch.value++
  resultLayer.value = null
  invokePending.value = false
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (resultLayer.value !== null) {
    event.preventDefault()
    closeResult()
    return
  }
  if (confirmPending.value !== null) {
    event.preventDefault()
    cancelConfirm()
  }
}

window.addEventListener('keydown', onKeydown)
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

function showUnexpectedResultError(action: ActionInfo): void {
  if (action.kind === 'query') resultLayer.value = null
  errorMessage.value = errorCopy(
    new ApiError({
      code: 'malformed_response',
      message: `invoke action ${action.name} 响应类型与操作类型不一致`,
      httpStatus: 200,
    }),
  )
  errorRetryable.value = false
  state.value = 'error'
}

async function runInvoke(action: ActionInfo, confirmed: boolean): Promise<void> {
  const epoch = requestEpoch.value
  invokePending.value = true
  try {
    const result = await invokeAction(action.name, confirmed)
    if (epoch !== requestEpoch.value) return
    if (result.kind !== action.kind) {
      showUnexpectedResultError(action)
      return
    }
    if (result.kind === 'exec') {
      if (result.ok) {
        const segments: string[] = []
        if (result.exitCode !== undefined) segments.push(`exit ${result.exitCode}`)
        if (result.durationMs !== undefined) segments.push(`${result.durationMs}ms`)
        emit('toast', segments.length > 0 ? `操作完成：${segments.join(' · ')}` : '操作完成', 'success')
      } else {
        const suffix = result.exitCode !== undefined ? `：exit ${result.exitCode}` : ''
        emit('toast', `操作失败${suffix}`, 'error')
      }
      return
    }
    // query：空/缺失 markdown → 错误态（errorCopy malformed 兜底文案），不渲染空弹层。
    const markdown = result.markdown
    if (typeof markdown !== 'string' || markdown.trim() === '') {
      resultLayer.value = null
      errorMessage.value = errorCopy(
        new ApiError({ code: 'malformed_response', message: 'invoke action query 响应无 markdown', httpStatus: 200 }),
      )
      errorRetryable.value = false
      state.value = 'error'
      return
    }
    resultLayer.value = {
      actionName: action.name,
      html: renderMarkdown(markdown),
      truncated: result.truncated === true,
    }
  } catch (error) {
    if (epoch !== requestEpoch.value) return
    if (action.kind === 'query') resultLayer.value = null
    emit('toast', errorCopy(error), 'error')
  } finally {
    if (epoch !== requestEpoch.value) return
    invokePending.value = false
    if (action.kind === 'exec') confirmPending.value = null
  }
}
</script>

<template>
  <section
    v-if="open"
    class="actions-menu"
    data-testid="actions-menu"
    role="menu"
    aria-label="服务器操作"
  >
      <p v-if="state === 'loading'" class="actions-menu__loading" data-testid="actions-menu-loading">加载中…</p>

      <div v-else-if="state === 'error'" class="actions-menu__error" data-testid="actions-menu-error">
        <p>{{ errorMessage }}</p>
        <button v-if="errorRetryable" type="button" data-testid="actions-menu-retry" @click="() => void loadCatalog()">重试</button>
      </div>

      <p v-else-if="catalog?.enabled === false" class="actions-menu__disabled" data-testid="actions-disabled">操作未启用</p>

      <ul v-else-if="catalog" class="actions-menu__list">
        <li v-for="action in catalog.actions" :key="action.name">
          <button
            type="button"
            role="menuitem"
            :data-testid="`action-item-${action.name}`"
            :data-kind="action.kind"
            :disabled="invokePending"
            @click="choose(action)"
          >
            <!-- Wave 3 F4 图标语义沿用：query 查询类 `description` / exec 执行类 `terminal`。 -->
            <IconDescription v-if="action.kind === 'query'" :size="16" />
            <IconTerminal v-else :size="16" />
            <span class="actions-menu__item-text">
              <span class="actions-menu__item-name">{{ action.name }}</span>
              <span class="actions-menu__item-desc">{{ action.description }}</span>
            </span>
          </button>
        </li>
        <li v-if="catalog.actions.length === 0" class="actions-menu__empty">暂无可用操作</li>
      </ul>

  </section>

    <DialogShell
      :open="confirmPending !== null"
      role="alertdialog"
      labelled-by="action-confirm-title"
      testid="action-confirm"
      panel-class="actions-menu__dialog"
      @request-close="cancelConfirm"
    >
      <template v-if="confirmPending">
        <h2 id="action-confirm-title" class="actions-menu__dialog-title">{{ confirmPending.name }}</h2>
        <p class="actions-menu__dialog-prompt">确定执行此操作？</p>
        <p v-if="confirmPending.description" class="actions-menu__dialog-description">{{ confirmPending.description }}</p>
        <div class="actions-menu__dialog-actions">
          <button type="button" data-testid="action-confirm-cancel" :disabled="invokePending" @click="cancelConfirm">取消</button>
          <button
            type="button"
            class="actions-menu__confirm-ok"
            data-testid="action-confirm-ok"
            :disabled="invokePending"
            @click="runInvoke(confirmPending, true)"
          >
            <span v-if="invokePending" class="actions-menu__spinner" data-testid="action-loading-spinner" aria-hidden="true"></span>
            {{ invokePending ? '执行中…' : '执行' }}
            <span v-if="invokePending" class="actions-menu__elapsed" data-testid="action-invoke-elapsed">{{ elapsedLabel }}</span>
          </button>
        </div>
      </template>
    </DialogShell>

    <DialogShell
      :open="resultLayer !== null"
      labelled-by="action-result-title"
      testid="action-result"
      :max-width="560"
      panel-class="actions-menu__dialog actions-menu__result"
      @request-close="closeResult"
    >
      <template v-if="resultLayer">
        <header class="actions-menu__result-header">
          <h2 id="action-result-title" class="actions-menu__dialog-title">{{ resultLayer.actionName }}</h2>
          <button type="button" data-testid="action-result-close" aria-label="关闭结果" @click="closeResult">×</button>
        </header>
        <p v-if="resultLayer.html === null" class="actions-menu__result-loading" data-testid="action-result-loading">
          <span class="actions-menu__spinner" data-testid="action-loading-spinner" aria-hidden="true"></span>
          查询中…
          <span class="actions-menu__elapsed" data-testid="action-invoke-elapsed">{{ elapsedLabel }}</span>
        </p>
        <!-- renderer 输出已在聊天消息渲染链路复用（含样式白名单防护），信任其净化。 -->
        <div v-else class="actions-menu__result-body" v-html="resultLayer.html"></div>
        <p v-if="resultLayer.truncated" class="actions-menu__result-truncated" data-testid="action-result-truncated">
          结果已截断
        </p>
      </template>
    </DialogShell>
</template>

<style scoped>
.actions-menu {
  margin-top: var(--sp-2);
  padding-top: var(--sp-2);
  border-top: 1px solid var(--outline-variant);
  /* B3：内嵌菜单区随连接浮层出场滑入（浮层本体在 ConnectionPopover，不属本批写域） */
  animation: menu-enter var(--dur-fast) var(--ease-out);
}

.actions-menu__loading,
.actions-menu__disabled,
.actions-menu__empty {
  margin: var(--sp-1) var(--sp-2);
  padding: var(--sp-2) 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-code);
  text-align: center;
}

.actions-menu__error {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  padding: var(--sp-2);
}

.actions-menu__error p {
  margin: 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-code);
}

.actions-menu__error button {
  align-self: flex-end;
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface-hover);
  color: var(--on-surface);
  cursor: pointer;
}

.actions-menu__list {
  display: flex;
  flex-direction: column;
  gap: var(--sp-0);
  margin: 0;
  padding: 0;
  list-style: none;
}

.actions-menu__list li button {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  width: 100%;
  padding: var(--sp-2) var(--sp-3);
  border: 0;
  border-radius: var(--r-md);
  background: transparent;
  color: var(--on-surface);
  text-align: left;
  cursor: pointer;
}

.actions-menu__list li button:hover:not(:disabled),
.actions-menu__list li button:focus-visible {
  background: var(--surface-hover);
}

.actions-menu__list li button:disabled {
  opacity: 0.5;
  cursor: default;
}

.actions-menu__item-text {
  display: flex;
  flex-direction: column;
  gap: var(--sp-0);
  min-width: 0;
}

.actions-menu__item-name {
  font-size: var(--fs-code);
  font-weight: var(--fw-semibold);
}

.actions-menu__item-desc {
  overflow: hidden;
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions-menu__dialog {
  display: flex;
  flex-direction: column;
  max-height: min(70vh, 680px);
}

.actions-menu__dialog-title {
  margin: 0;
  font-size: var(--fs-title);
  line-height: var(--lh-body);
}

.actions-menu__dialog-description {
  margin: var(--sp-2) 0 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-code);
  line-height: var(--lh-body);
}

.actions-menu__dialog-prompt {
  margin: var(--sp-3) 0 0;
  font-size: var(--fs-body);
}

.actions-menu__dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--sp-2);
  margin-top: var(--sp-5);
}

.actions-menu__dialog-actions button {
  padding: var(--sp-2) var(--sp-4);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface-hover);
  color: var(--on-surface);
  cursor: pointer;
}

.actions-menu__confirm-ok {
  border-color: var(--primary) !important;
  background: var(--primary) !important;
  color: var(--on-primary) !important;
}

.actions-menu__result {
  width: min(100%, 560px);
}

.actions-menu__result-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  margin-bottom: var(--sp-3);
}

.actions-menu__result-header button {
  padding: var(--sp-0) var(--sp-2);
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
}

.actions-menu__result-body {
  min-height: 0;
  overflow: auto;
  font-size: var(--fs-code);
  line-height: var(--lh-prose);
}

.actions-menu__result-loading {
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

.actions-menu__spinner {
  width: 14px;
  height: 14px;
  border: 2px solid var(--outline-variant);
  border-top-color: var(--primary);
  border-radius: 50%;
  animation: actions-menu-spin 0.8s linear infinite;
}

.actions-menu__elapsed {
  font-variant-numeric: tabular-nums;
}

@keyframes actions-menu-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .actions-menu__spinner {
    animation: none;
  }
}

.actions-menu__result-truncated {
  margin: var(--sp-2) 0 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  text-align: center;
}
</style>
