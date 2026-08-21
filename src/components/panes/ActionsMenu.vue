<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ActionCatalog, ActionInfo } from '../../api/protocol'
import { getActions, invokeAction } from '../../api/endpoints'
import { ApiError } from '../../api/client'
import { errorCopy } from '../../api/errorCopy'
import { renderMarkdown } from '../../markdown/renderer'
import { IconDescription, IconTerminal } from '../chat/icons'

/**
 * T9（ux-batch-d #5）：logo 服务器操作菜单——打开即拉 ActionCatalog（无缓存），
 * exec/query 经 invokeAction 执行；requireConfirm 走菜单内确认（对照
 * SessionActionMenu/SessionConfirmDialog 既有模式）；query 结果用既有 markdown
 * renderer 渲染弹层；invoke 错误经 errorCopy（action 契约族文案）toast 上抛。
 * 浮层定位/外点关闭/Escape/resize+scroll 关闭对照 ConnectionPopover 既有模式。
 */
const props = defineProps<{
  open: boolean
  anchor?: HTMLElement | null
}>()

const emit = defineEmits<{
  close: []
  toast: [message: string, variant?: 'info' | 'success' | 'warning' | 'error']
}>()

type MenuState = 'idle' | 'loading' | 'error' | 'ready'

const state = ref<MenuState>('idle')
const catalog = ref<ActionCatalog | null>(null)
const errorMessage = ref('')
/** catalog 拉取失败可重试；query 结果 malformed 不可重试（文案态）。 */
const errorRetryable = ref(true)
const invokePending = ref(false)
const confirmPending = ref<ActionInfo | null>(null)
const resultLayer = ref<{ html: string; truncated: boolean } | null>(null)

const menuEl = ref<HTMLElement | null>(null)
const style = ref<Record<string, string>>({})

function position(): void {
  if (!props.open) return
  const width = 280
  if (props.anchor === null || props.anchor === undefined) {
    // 无锚点（防御）：固定左上，正对 logo 位置。
    style.value = { left: '8px', top: '56px', width: `${width}px` }
    return
  }
  const rect = props.anchor.getBoundingClientRect()
  const height = menuEl.value?.offsetHeight ?? 200
  const gap = 6
  const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8)
  const below = rect.bottom + gap
  const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - height - gap)
  style.value = { left: `${left}px`, top: `${top}px`, width: `${width}px` }
}

function close(): void {
  emit('close')
  void nextTick(() => props.anchor?.focus())
}

function onDocumentPointer(event: PointerEvent): void {
  const target = event.target
  if (!(target instanceof Node)) return
  if (menuEl.value?.contains(target) || props.anchor?.contains(target)) return
  close()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  close()
}

function install(): void {
  document.addEventListener('pointerdown', onDocumentPointer)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', close)
  window.addEventListener('scroll', close, true)
}

function uninstall(): void {
  document.removeEventListener('pointerdown', onDocumentPointer)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', close)
  window.removeEventListener('scroll', close, true)
}

/** 每次打开重拉（无缓存）；关闭即重置全部状态。 */
async function loadCatalog(): Promise<void> {
  state.value = 'loading'
  errorRetryable.value = true
  try {
    catalog.value = await getActions()
    state.value = 'ready'
  } catch (error) {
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
    uninstall()
    reset()
    if (!open) return
    await nextTick()
    position()
    install()
    void loadCatalog()
    menuEl.value?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
  },
  { immediate: true },
)

onBeforeUnmount(uninstall)

/** T9-C5：in-flight 门——invoke 进行中拒绝新的选择（列表项同步 disabled）。 */
function choose(action: ActionInfo): void {
  if (invokePending.value) return
  if (action.requireConfirm) {
    confirmPending.value = action
    return
  }
  void runInvoke(action, false)
}

function cancelConfirm(): void {
  if (invokePending.value) return
  confirmPending.value = null
}

async function runInvoke(action: ActionInfo, confirmed: boolean): Promise<void> {
  confirmPending.value = null
  invokePending.value = true
  try {
    const result = await invokeAction(action.name, confirmed)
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
      errorMessage.value = errorCopy(
        new ApiError({ code: 'malformed_response', message: 'invoke action query 响应无 markdown', httpStatus: 200 }),
      )
      errorRetryable.value = false
      state.value = 'error'
      return
    }
    resultLayer.value = { html: renderMarkdown(markdown), truncated: result.truncated === true }
  } catch (error) {
    emit('toast', errorCopy(error), 'error')
  } finally {
    invokePending.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <section
      v-if="open"
      ref="menuEl"
      class="actions-menu"
      data-testid="actions-menu"
      role="menu"
      aria-label="服务器操作"
      :style="style"
    >
      <p v-if="state === 'loading'" class="actions-menu__loading" data-testid="actions-menu-loading">加载中…</p>

      <div v-else-if="state === 'error'" class="actions-menu__error" data-testid="actions-menu-error">
        <p>{{ errorMessage }}</p>
        <button v-if="errorRetryable" type="button" data-testid="actions-menu-retry" @click="loadCatalog">重试</button>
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

      <!-- T9-C2：exec+requireConfirm 确认（菜单内实现，对照 SessionConfirmDialog 取消/确认模式）。 -->
      <div v-if="confirmPending" class="actions-menu__confirm" data-testid="action-confirm" role="dialog" aria-label="确认操作">
        <p class="actions-menu__confirm-text">确定执行「{{ confirmPending.name }}」？</p>
        <div class="actions-menu__confirm-actions">
          <button type="button" data-testid="action-confirm-cancel" :disabled="invokePending" @click="cancelConfirm">取消</button>
          <button
            type="button"
            class="actions-menu__confirm-ok"
            data-testid="action-confirm-ok"
            :disabled="invokePending"
            @click="runInvoke(confirmPending, true)"
          >
            {{ invokePending ? '执行中…' : '执行' }}
          </button>
        </div>
      </div>
    </section>

    <!-- T9-C3：query 结果弹层（既有 markdown renderer 渲染；truncated 附截断提示）。 -->
    <div
      v-if="open && resultLayer !== null"
      class="actions-menu__result"
      data-testid="action-result"
      role="dialog"
      aria-label="操作结果"
    >
      <header class="actions-menu__result-header">
        <span>操作结果</span>
        <button type="button" data-testid="action-result-close" aria-label="关闭结果" @click="resultLayer = null">×</button>
      </header>
      <!-- renderer 输出已在聊天消息渲染链路复用（含样式白名单防护），信任其净化。 -->
      <div class="actions-menu__result-body" v-html="resultLayer.html"></div>
      <p v-if="resultLayer.truncated" class="actions-menu__result-truncated" data-testid="action-result-truncated">
        结果已截断
      </p>
    </div>
  </Teleport>
</template>

<style scoped>
.actions-menu {
  position: fixed;
  z-index: var(--z-popover);
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--outline-variant);
  border-radius: 8px;
  background: var(--surface);
  color: var(--on-surface);
  box-shadow: var(--shadow-popover);
}

.actions-menu__loading,
.actions-menu__disabled,
.actions-menu__empty {
  margin: 4px 8px;
  padding: 8px 0;
  color: var(--text-secondary);
  font-size: 13px;
  text-align: center;
}

.actions-menu__error {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
}

.actions-menu__error p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.actions-menu__error button {
  align-self: flex-end;
  padding: 6px 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--surface-hover);
  color: var(--text-primary);
  cursor: pointer;
}

.actions-menu__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.actions-menu__list li button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary);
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
  gap: 2px;
  min-width: 0;
}

.actions-menu__item-name {
  font-size: 13px;
  font-weight: 600;
}

.actions-menu__item-desc {
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions-menu__confirm {
  margin-top: 6px;
  padding: 10px;
  border-top: 1px solid var(--outline-variant);
}

.actions-menu__confirm-text {
  margin: 0 0 10px;
  font-size: 13px;
}

.actions-menu__confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.actions-menu__confirm-actions button {
  padding: 6px 14px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--surface-hover);
  color: var(--text-primary);
  cursor: pointer;
}

.actions-menu__confirm-ok {
  border-color: var(--primary) !important;
  background: var(--primary) !important;
  color: var(--on-primary) !important;
}

.actions-menu__result {
  position: fixed;
  z-index: var(--z-popover);
  top: 50%;
  left: 50%;
  display: flex;
  flex-direction: column;
  width: min(92vw, 560px);
  max-height: 70vh;
  padding: 12px;
  border: 1px solid var(--outline-variant);
  border-radius: 8px;
  background: var(--surface);
  color: var(--on-surface);
  box-shadow: var(--shadow-popover);
  transform: translate(-50%, -50%);
}

.actions-menu__result-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 14px;
  font-weight: 600;
}

.actions-menu__result-header button {
  padding: 2px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.actions-menu__result-body {
  overflow: auto;
  font-size: 13px;
  line-height: 1.6;
}

.actions-menu__result-truncated {
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 12px;
  text-align: center;
}
</style>
