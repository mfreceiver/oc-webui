<script setup lang="ts">
import { computed, effectScope, onScopeDispose, provide, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import LeftPane from '../components/panes/LeftPane.vue'
import RightPane from '../components/panes/RightPane.vue'
import { useProjectFavorites } from '../composables/useProjectFavorites'
import { useDirectories } from '../composables/useResourceQueries'
import { isRightPaneTabNavigation } from '../composables/useRightPane'
import { useSseAdapter, type SseAdapter } from '../sse'
import { useToast } from '../ui/feedback/useToast'
import ConfirmDialog from '../ui/overlays/ConfirmDialog.vue'
import DialogRoot from '../ui/overlays/DialogRoot.vue'
import WorkspaceLayout from '../layouts/WorkspaceLayout.vue'
import { createSessionCommands } from '../features/sessions/useSessionCommands'
import { useSessionIndex } from '../features/sessions/useSessionIndex'
import { createWorkspaceControllers, WORKSPACE_CONTROLLERS } from '../features/workspace/useWorkspaceControllers'
import { createWorkspaceEventDispatcher } from '../features/workspace/useWorkspaceEventBridge'
import { useWorkspacePanes } from '../features/workspace/useWorkspacePanes'
import { WORKSPACE_PANE_CONTROLLER } from '../features/workspace/useWorkspacePaneController'
import { useWorkspacePresentation } from '../features/workspace/useWorkspacePresentation'
import { useWorkspaceSelection } from '../features/workspace/useWorkspaceSelection'
import { useWorkspaceRightPaneRoute } from '../features/workspace/useWorkspaceRightPaneRoute'
import WorkspaceRouteOutlet from '../features/workspace/WorkspaceRouteOutlet.vue'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const favorites = useProjectFavorites()
const directories = useDirectories()
const recent = useSessionIndex({ favorites: favorites.favorites })
const selection = useWorkspaceSelection()
const panes = useWorkspacePanes()
const rightPaneRoute = useWorkspaceRightPaneRoute({ route, router, directory: selection.directory })
const controllers = createWorkspaceControllers()
const commands = createSessionCommands()
provide(WORKSPACE_CONTROLLERS, controllers)
provide(WORKSPACE_PANE_CONTROLLER, {
  toggleLeft: panes.toggleLeft,
  toggleRight: panes.toggleRight,
})

function refreshWorkflow(): void {
  void controllers.workflow.refresh().catch(() => undefined)
}

const eventBridge = createWorkspaceEventDispatcher({
  fallbackDirectory: () => selection.directory.value ?? '',
  resolveSession: (directory, sessionID) => controllers.find(directory, sessionID)?.eventTarget ?? null,
  errors: controllers.errors,
  workflow: controllers.workflow,
  onDigest: recent.onDigest,
  onResync: () => {
    recent.onResync()
    directories.onResync()
    refreshWorkflow()
  },
})
refreshWorkflow()
const controlAdapter = useSseAdapter({
  target: { scope: 'global' },
  onEvent: (event) => {
    eventBridge(event)
    if (event.type === 'qp') refreshWorkflow()
  },
  autoConnect: true,
})
const tokenAdapter = shallowRef<SseAdapter | null>(null)
let tokenScope: ReturnType<typeof effectScope> | null = null
function disposeTokenAdapter(): void {
  tokenAdapter.value?.dispose()
  tokenScope?.stop()
  tokenAdapter.value = null
  tokenScope = null
}
watch([selection.sessionID, selection.directory], ([sessionID, directory]) => {
  disposeTokenAdapter()
  if (sessionID === null || directory === null) return
  controllers.chat(directory, sessionID)
  tokenScope = effectScope()
  tokenAdapter.value = tokenScope.run(() => useSseAdapter({
    target: { scope: 'token', sessionID },
    directory,
    onEvent: eventBridge,
    autoConnect: true,
  })) ?? null
}, { immediate: true })

const presentation = useWorkspacePresentation(controlAdapter, tokenAdapter)
const selectedSession = computed(() => recent.fullMerged.value.find((session) =>
  session.id === selection.sessionID.value && session.directory === selection.directory.value,
) ?? null)
const selectedParentId = computed(() => {
  const directory = selection.directory.value
  const sessionID = selection.sessionID.value
  return directory === null || sessionID === null ? null : recent.rootSessionIDOf(directory, sessionID)
})
const selectedController = computed(() => {
  const directory = selection.directory.value
  const sessionID = selection.sessionID.value
  return directory === null || sessionID === null ? null : controllers.chat(directory, sessionID)
})
const selectedMessages = computed(() => selectedController.value?.authorityMessages.value ?? [])
const selectedContextUsage = computed(() => selectedController.value?.contextUsage.value ?? null)
const selectedLastRequestTokens = computed(() => selectedController.value?.lastRequestTokens.value ?? null)
const selectedTodos = computed(() => selectedController.value?.todos.value ?? null)
watch([selectedController, selectedSession], ([controller, session]) => {
  controller?.setSessionTitle(session?.title ?? null)
}, { immediate: true })
const pendingSids = computed(() => new Set(controllers.workflow.snapshot.value.visibleKeys.map((key) =>
  controllers.workflow.snapshot.value.requests[key]?.sessionID,
).filter((id): id is string => typeof id === 'string')))
const busySessionIds = computed(() => new Set([...recent.compositeStatuses.value.entries()]
  .filter(([, status]) => status.selfBusy)
  .map(([key]) => key.slice(key.lastIndexOf('\0') + 1))))
const renameTarget = ref<{ id: string; directory: string; title: string } | null>(null)
const renameTitle = ref('')
/**
 * 缺陷A：FolderPickerDialog 开闭状态。LeftPane 内部渲染弹窗本体，开闭由本
 * ref 下发（:folder-picker-open）；「关联项目弹窗 → 按目录浏览」经
 * @browse-directory 上抛。独立于 closeFloats/路由 watch 体系——弹窗自身不发
 * 起导航，浮窗收回（真实导航/Esc）不应连带关闭它，与 RenameDialog/Confirm
 * Dialog 的浮层互斥由 LeftPane 保证（浏览前先关关联项目弹窗）。
 */
const folderPickerOpen = ref(false)

/** 关联项目成功（LinkProjectDialog / FolderPickerDialog 上抛；addFavorite 幂等，弹窗内部已自加）。 */
function onLinkedProject(directory: string): void {
  favorites.addFavorite(directory)
}

/** 取消关联（LinkedProjectsSection 上抛，仅对已收藏目录触发）：toggleFavorite 即移除。 */
function onUnlinkProject(directory: string): void {
  favorites.toggleFavorite(directory)
}

/**
 * 缺陷B：会话选择统一入口。compact（<768 抽屉）模式选择成功后关闭左抽屉
 * （scrim 随 SideSheet 卸载，不再拦截 composer 点击）；desktop 左栏常驻不
 * 受影响。select / selectProjectSession 两条上抛路径共用。
 */
async function selectSession(payload: { id: string; directory: string }): Promise<void> {
  await selection.select(payload)
  if (panes.compact.value) panes.closeLeft()
}

function notify(message: string, variant: 'info' | 'success' | 'warning' | 'error' = 'info'): void {
  toast.push(message, { kind: variant === 'warning' ? 'info' : variant })
}
async function requestAction(kind: 'archive' | 'delete', session: { id: string; directory: string; title?: string }): Promise<void> {
  await commands.requestSubtree(kind, session.id, session.directory, session.title ?? session.id)
}
async function confirmAction(): Promise<void> {
  const result = await commands.confirm()
  if (result === null) return
  notify(result.failed === 0 ? `已处理 ${result.succeeded} 个会话` : `${result.failed}/${result.total} 个会话处理失败`, result.failed === 0 ? 'success' : 'error')
  await recent.refresh()
  if (selection.sessionID.value !== null && commands.confirmation.value === null) await selection.clear()
}
async function requestAbort(rootID: string, directory: string): Promise<void> {
  await commands.requestAbortSubtree(rootID, directory, '强制中止会话及子任务')
}
function openRename(session: { id: string; directory: string; title?: string }): void {
  const title = session.title ?? session.id
  renameTarget.value = { ...session, title }
  renameTitle.value = title
}
async function saveRename(): Promise<void> {
  const target = renameTarget.value
  const title = renameTitle.value.trim()
  if (target === null || title === '') return
  try {
    await commands.rename(target.id, target.directory, title)
    recent.updateLocalTitle(target.directory, target.id, title)
    renameTarget.value = null
    notify('会话已重命名', 'success')
  } catch (error) {
    notify(error instanceof Error ? error.message : '重命名失败', 'error')
  }
}
async function createInProject(directory: string): Promise<void> {
  try {
    const session = await commands.create(directory)
    await recent.refresh()
    await selection.select({ id: session.id, directory })
  } catch (error) {
    notify(error instanceof Error ? error.message : '创建会话失败', 'error')
  }
}

// 缺陷1修复：右栏 tab 桥（useWorkspaceRightPaneRoute）在 tab 切换 / openFile 时
// replace 到同会话的 session-* 子路由——这类「会话内右栏导航」不收回浮窗，
// 否则点击右栏 tab 会让浮窗右栏自己关掉；真实导航（换会话/进出工作区）仍
// 触发 closeFloats。fullPath 仍入 source 以覆盖同 name 的 query 变更兜底。
watch(
  () => [route.name, route.params.sessionId, route.fullPath] as const,
  ([name, sessionId], [prevName, prevSessionId]) => {
    if (isRightPaneTabNavigation({ name: prevName, sessionId: prevSessionId }, { name, sessionId })) return
    panes.closeFloats()
  },
)
onScopeDispose(() => {
  disposeTokenAdapter()
  controlAdapter.dispose()
  rightPaneRoute.dispose()
  eventBridge.dispose()
  controllers.dispose()
})
</script>

<template>
  <WorkspaceLayout
    :compact="panes.compact.value"
    :left-visible="panes.leftVisible.value"
    :right-visible="panes.rightVisible.value"
    :left-open="panes.leftOpen.value"
    :right-open="panes.rightOpen.value"
    :left-floating="panes.leftFloating.value"
    :right-floating="panes.rightFloating.value"
    :left-width="panes.leftWidth.value"
    :right-width="panes.rightWidth.value"
    :left-min="panes.leftMin"
    :left-max="panes.leftMax"
    :right-min="panes.rightMin"
    :right-max="panes.rightMax"
    @close-left="panes.closeLeft"
    @close-right="panes.closeRight"
    @resize-left="panes.resizeLeft"
    @resize-right="panes.resizeRight"
    @commit-left="panes.commitLeft"
    @commit-right="panes.commitRight"
    @reset-left="panes.resetLeft"
    @reset-right="panes.resetRight"
  >
    <template #left>
      <LeftPane
        :sse="presentation.sse.value"
        :token-diagnostics="presentation.tokenDiagnostics.value"
        :drawer-open="panes.leftOpen.value"
        :sessions="recent.sessions.value"
        :project-groups="recent.projectGroups.value"
        :statuses="recent.statuses.value"
        :activity-by-key="recent.activityByKey.value"
        :degraded="recent.degraded.value"
        :partial="recent.partial.value"
        :has-more="recent.hasMore.value"
        :recent-loading="recent.loading.value"
        :recent-error="recent.error.value"
        :pending-sids="pendingSids"
        :favorites="favorites.favorites.value"
        :directories="directories.directories.value"
        :selected-id="selection.sessionID.value"
        :selected-parent-id="selectedParentId"
        :child-activity-of="recent.childActivityOf"
        :busy-session-ids="busySessionIds"
        :composite-statuses="recent.compositeStatuses.value"
        :topology-incomplete="!recent.topologyComplete.value"
        :folder-picker-open="folderPickerOpen"
        @select="selectSession"
        @select-project-session="selectSession"
        @load-more="recent.loadMore"
        @project-click="favorites.addFavorite"
        @linked="onLinkedProject"
        @unlink="onUnlinkProject"
        @browse-directory="folderPickerOpen = true"
        @close-folder-picker="folderPickerOpen = false"
        @archive="requestAction('archive', $event.session)"
        @delete="requestAction('delete', $event.session)"
        @rename="openRename($event.session)"
        @create-in-project="createInProject"
        @force-abort="requestAbort($event.rootId, $event.directory)"
        @toast="notify"
      />
    </template>
    <WorkspaceRouteOutlet />
    <template #right>
      <RightPane
        :session-id="selection.sessionID.value"
        :directory="selection.directory.value"
        :session="selectedSession"
        :session-page-degraded="recent.degraded.value"
        :messages="selectedMessages"
        :context-usage="selectedContextUsage"
        :last-request-tokens="selectedLastRequestTokens"
        :todos="selectedTodos"
        :pin="panes.compact.value ? null : panes.rightVisible.value ? 'dock' : 'float'"
        :pinned="panes.pinnedRight.value"
        @toggle-pin="panes.togglePin"
        @toast="notify"
      />
    </template>
  </WorkspaceLayout>

  <ConfirmDialog
    :open="commands.confirmation.value !== null"
    :title="commands.confirmation.value?.kind === 'abort-subtree' ? '强制中止子树？' : commands.confirmation.value?.kind === 'delete' ? '删除会话？' : '归档会话？'"
    :body="commands.confirmation.value === null ? '' : `此操作将影响 ${commands.confirmation.value.ids.length} 个会话：${commands.confirmation.value.title}`"
    :confirm-text="commands.confirmation.value?.kind === 'delete' ? '删除' : '确认'"
    danger
    @confirm="confirmAction"
    @cancel="commands.cancel"
    @update:open="!$event && commands.cancel()"
  />
  <DialogRoot :open="renameTarget !== null" title="重命名会话" @update:open="!$event && (renameTarget = null)">
    <form class="rename-form" @submit.prevent="saveRename">
      <label for="workspace-rename">会话名称</label>
      <input id="workspace-rename" v-model="renameTitle" autocomplete="off" />
    </form>
    <template #footer>
      <button type="button" @click="renameTarget = null">取消</button>
      <button type="button" :disabled="renameTitle.trim() === ''" @click="saveRename">保存</button>
    </template>
  </DialogRoot>
</template>

<style scoped>
.rename-form { display: grid; gap: var(--sp-2); }
.rename-form label { color: var(--on-surface-variant); font-size: var(--fs-small); }
.rename-form input { min-height: var(--control-height); padding: 0 var(--sp-3); border: 1px solid var(--outline-variant); border-radius: var(--r-sm); background: var(--surface); color: var(--on-surface); }
</style>
