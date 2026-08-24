<script setup lang="ts">
import { computed, inject, onMounted, provide } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ToastHost from '../../ui/feedback/ToastHost.vue'
import { useToast } from '../../ui/feedback/useToast'
import ChatComposer from './composer/ChatComposer.vue'
import { CHAT_SESSION_CONTROLLER } from './controllers/useChatSessionController'
import MessageTimeline from './timeline/MessageTimeline.vue'
import { WORKSPACE_CONTROLLERS } from '../workspace/useWorkspaceControllers'
import WorkspacePaneToolbar from '../workspace/WorkspacePaneToolbar.vue'
import ProviderErrorBanner from './ProviderErrorBanner.vue'
import PermissionCardView from './workflow/PermissionCardView.vue'
import QuestionCardView from './workflow/QuestionCardView.vue'
import { directoryColor } from '../../composables/useDirectoryColor'
import { dirBasename } from '../../utils/path'

const route = useRoute()
const router = useRouter()
const workspace = inject(WORKSPACE_CONTROLLERS)
if (workspace === undefined) throw new Error('ChatSessionView requires WorkspaceControllers')
const directory = typeof route.query.directory === 'string' ? route.query.directory : ''
const sessionID = String(route.params.sessionId)
const controller = workspace.chat(directory, sessionID)
provide(CHAT_SESSION_CONTROLLER, controller)
const sessionShort = sessionID.slice(0, 8)
const sessionTitle = computed(() => controller.sessionTitle.value?.trim() || null)
const toolbarTitle = computed(() => sessionTitle.value ?? sessionShort)
const directoryWatermark = computed(() => {
  if (directory.trim() === '') return null
  const name = dirBasename(directory)
  const width = [...name].reduce((total, character) => total + (character.charCodeAt(0) > 0x2e7f ? 2 : 1), 0)
  const size = width <= 10
    ? 'var(--fs-display)'
    : width <= 16
      ? 'clamp(2rem, 6.5vw, 5.5rem)'
      : width <= 24
        ? 'clamp(1.6rem, 5vw, 4.2rem)'
        : width <= 36
          ? 'clamp(1.25rem, 4vw, 3.2rem)'
          : 'clamp(1rem, 3vw, 2.4rem)'
  return { name, color: `${directoryColor(directory)}26`, size }
})
const providerError = computed(() => controller.snapshot.value.lastError)
const toast = useToast()
const workflowRequests = computed(() => workspace.workflow.snapshot.value.visibleKeys.flatMap((key) => {
  const request = workspace.workflow.snapshot.value.requests[key]
  return request !== undefined && request.directory === directory && request.sessionID === sessionID ? [request] : []
}))

onMounted(() => { void controller.loadInitial() })
function navigateSubagent(subagentSessionID: string): void {
  void router.push({ path: `/s/${subagentSessionID}`, query: { directory } })
}
async function send(): Promise<void> { if (!await controller.send() && controller.error.value !== null) toast.push(controller.error.value, { kind: 'error' }) }
async function revert(messageID: string): Promise<void> { if (!await controller.revert(messageID) && controller.error.value !== null) toast.push(controller.error.value, { kind: 'error' }) }
async function fork(messageID: string): Promise<void> { if (await controller.fork(messageID)) toast.push('Fork created', { kind: 'success' }); else if (controller.error.value !== null) toast.push(controller.error.value, { kind: 'error' }) }
</script>

<template>
  <section class="chat-session-view" data-testid="chat-session-view" aria-label="Chat session">
    <div class="chat-session-view__heading">
      <WorkspacePaneToolbar :title="toolbarTitle" :full-title="sessionID" :context-usage="controller.contextUsage.value" />
    </div>
    <div class="chat-session-view__canvas">
      <div
        v-if="directoryWatermark"
        class="chat-session-view__directory-watermark"
        data-testid="chat-directory-watermark"
        aria-hidden="true"
        :style="{ color: directoryWatermark.color, '--wm-size': directoryWatermark.size }"
      >
        <span class="chat-session-view__directory-watermark-text truncate-single">{{ directoryWatermark.name }}</span>
      </div>
      <MessageTimeline :snapshot="controller.snapshot.value" :loading="controller.loading.value" :error="controller.error.value" :directory="directory" @load-more="controller.loadMore" @retry="controller.loadInitial" @revert="revert" @fork="fork" @expanded="controller.setExpanded" @navigate-subagent="navigateSubagent" />
      <ToastHost placement="chat" />
    </div>
    <div class="chat-session-view__composer" :style="{ '--directory-accent': directoryColor(directory || '/') }">
      <ProviderErrorBanner v-if="providerError" :error="providerError" :retrying="controller.loading.value" @retry="controller.retryProviderError" />
      <div v-if="workflowRequests.length > 0" class="chat-session-view__workflow" aria-label="待处理请求">
        <template v-for="request in workflowRequests" :key="request.key">
          <QuestionCardView v-if="request.kind === 'question'" :request-key="request.key" />
          <PermissionCardView v-else :request-key="request.key" />
        </template>
      </div>
      <ChatComposer
        v-model="controller.draft.value"
        :mutation="controller.mutation.value"
        :agent-name="controller.selectedAgent.value"
        :selected-model="controller.selectedModel.value"
        @select-agent="controller.selectAgent"
        @select-model="controller.selectModel"
        @submit="send"
        @abort="controller.abort"
      />
    </div>
  </section>
</template>

<style scoped>
.chat-session-view { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; height: 100%; min-height: 0; background: transparent; }
.chat-session-view__heading { position: relative; min-width: 0; }
.chat-session-view__canvas { position: relative; min-height: 0; overflow: hidden; }
.chat-session-view__canvas > :deep(.timeline) { position: relative; z-index: var(--z-raised); height: 100%; }
.chat-session-view__directory-watermark { position: absolute; inset: 0; z-index: var(--z-base); display: grid; place-items: center; padding: var(--sp-8); overflow: hidden; color: var(--on-surface-variant); font-size: var(--wm-size, var(--fs-display)); font-weight: var(--fw-semibold); line-height: var(--lh-tight); text-align: center; pointer-events: none; user-select: none; }
.chat-session-view__directory-watermark-text { max-width: min(100%, var(--chat-measure, 1080px)); }
.chat-session-view__composer { padding: var(--sp-2) 0 var(--sp-4); background: var(--surface-c-low); }
.chat-session-view__workflow { display: grid; gap: var(--sp-2); width: min(860px, calc(100% - var(--sp-6))); max-height: min(45vh, 520px); margin: 0 auto var(--sp-2); overflow: auto; }
</style>
