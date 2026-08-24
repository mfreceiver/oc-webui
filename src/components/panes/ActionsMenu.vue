<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ActionCatalog, ActionInfo } from '../../api/contracts'
import { invokeAction, getActions } from '../../api/resources'
import { ApiError } from '../../api/transport'
import { errorCopy } from '../../api/errorCopy'
import { useElapsedTimer } from '../../composables/useElapsedTimer'
import DialogShell from '../DialogShell.vue'
import { IconDescription, IconTerminal } from '../chat/icons'

/**
 * T9（ux-batch-d #5）：logo 服务器操作菜单——打开即拉 ActionCatalog（无缓存）。
 * exec 经 invokeAction 执行且一律走独立确认模态，invoke 错误经 errorCopy
 * （action 契约族文案）toast 上抛；query（浏览类）不再自持结果弹层——
 * 点击即 emit('action') 上抛，由 LeftPane 关闭连接浮窗并挂载独立生命周期的
 * ActionResultDialog（弹窗内点击/复制文本不再连带关闭浮窗）。
 */
const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  toast: [message: string, variant?: 'info' | 'success' | 'warning' | 'error']
  /** 浏览类（kind=query）操作选择——上层负责关闭浮窗并打开 ActionResultDialog。 */
  action: [action: ActionInfo]
}>()

type MenuState = 'idle' | 'loading' | 'error' | 'ready'

const state = ref<MenuState>('idle')
const catalog = ref<ActionCatalog | null>(null)
const errorMessage = ref('')
/** catalog 拉取失败可重试；invoke malformed 不可重试（文案态）。 */
const errorRetryable = ref(true)
const invokePending = ref(false)
/** 打开周期和操作选择共同定义异步回写的有效代次。 */
const requestEpoch = ref(0)
const confirmPending = ref<ActionInfo | null>(null)
const modalRequestPending = computed(() => invokePending.value && confirmPending.value !== null)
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
    emit('action', action)
    return
  }
  confirmPending.value = action
}

function cancelConfirm(): void {
  if (invokePending.value) return
  confirmPending.value = null
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (confirmPending.value !== null) {
    event.preventDefault()
    cancelConfirm()
  }
}

window.addEventListener('keydown', onKeydown)
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

function showUnexpectedResultError(action: ActionInfo): void {
  errorMessage.value = errorCopy(
    new ApiError({
      kind: 'decode',
      endpoint: {
        method: 'POST',
        path: `/slimapi/action/${action.name}`,
        url: `/slimapi/action/${encodeURIComponent(action.name)}?v=4`,
      },
      issue: `响应类型与操作类型不一致`,
    }),
  )
  errorRetryable.value = false
  state.value = 'error'
}

async function runInvoke(action: ActionInfo, confirmed: boolean): Promise<void> {
  const epoch = requestEpoch.value
  invokePending.value = true
  try {
    const result = await invokeAction(action.name, { confirm: confirmed })
    if (epoch !== requestEpoch.value) return
    // exec 契约期望 exec 形状（ok/exitCode）；query 形状混入 → malformed 错误态。
    if (result.kind !== 'exec') {
      showUnexpectedResultError(action)
      return
    }
    if (result.ok) {
      const segments: string[] = []
      if (result.exit_code !== null) segments.push(`exit ${result.exit_code}`)
      if (result.duration_ms !== null) segments.push(`${result.duration_ms}ms`)
      emit('toast', segments.length > 0 ? `操作完成：${segments.join(' · ')}` : '操作完成', 'success')
    } else {
      const suffix = result.exit_code !== null ? `：exit ${result.exit_code}` : ''
      emit('toast', `操作失败${suffix}`, 'error')
    }
  } catch (error) {
    if (epoch !== requestEpoch.value) return
    emit('toast', errorCopy(error), 'error')
  } finally {
    if (epoch !== requestEpoch.value) return
    invokePending.value = false
    confirmPending.value = null
  }
}
</script>

<template>
  <section
    v-if="open"
    class="actions-menu"
    data-testid="actions-menu"
    role="menu"
    aria-label="快捷指令"
  >
      <h3>快捷指令</h3>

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
              <span class="actions-menu__item-desc truncate-single">{{ action.description }}</span>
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
            <span v-if="invokePending" class="spinner actions-menu__spinner" data-testid="action-loading-spinner" aria-hidden="true"></span>
            {{ invokePending ? '执行中…' : '执行' }}
            <span v-if="invokePending" class="actions-menu__elapsed" data-testid="action-invoke-elapsed">{{ elapsedLabel }}</span>
          </button>
        </div>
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

.actions-menu h3 {
  margin: 0 0 var(--sp-3);
  color: var(--on-surface);
  font-size: var(--fs-small);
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
  opacity: var(--opacity-disabled);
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
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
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

/* R6.4：spinner 视觉（边框配色/旋转/降级）统一走全局 .spinner（style.css），此处仅留尺寸覆盖。 */
.actions-menu__spinner {
  width: 14px;
  height: 14px;
}

.actions-menu__elapsed {
  font-variant-numeric: tabular-nums;
}
</style>
