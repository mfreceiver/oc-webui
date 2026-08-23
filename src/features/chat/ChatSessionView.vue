<script setup lang="ts">
import { inject, onMounted, provide } from 'vue'
import { useRoute } from 'vue-router'
import { useToast } from '../../ui/feedback/useToast'
import ChatComposer from './composer/ChatComposer.vue'
import { CHAT_SESSION_CONTROLLER } from './controllers/useChatSessionController'
import MessageTimeline from './timeline/MessageTimeline.vue'
import { WORKSPACE_CONTROLLERS } from '../workspace/useWorkspaceControllers'
import WorkspacePaneToolbar from '../workspace/WorkspacePaneToolbar.vue'

const route = useRoute()
const workspace = inject(WORKSPACE_CONTROLLERS)
if (workspace === undefined) throw new Error('ChatSessionView requires WorkspaceControllers')
const directory = typeof route.query.directory === 'string' ? route.query.directory : ''
const sessionID = String(route.params.sessionId)
const controller = workspace.chat(directory, sessionID)
provide(CHAT_SESSION_CONTROLLER, controller)
const toast = useToast()

onMounted(() => { void controller.loadInitial() })
async function send(): Promise<void> { if (!await controller.send() && controller.error.value !== null) toast.push(controller.error.value, { kind: 'error' }) }
async function revert(messageID: string): Promise<void> { if (!await controller.revert(messageID) && controller.error.value !== null) toast.push(controller.error.value, { kind: 'error' }) }
async function fork(messageID: string): Promise<void> { if (await controller.fork(messageID)) toast.push('Fork created', { kind: 'success' }); else if (controller.error.value !== null) toast.push(controller.error.value, { kind: 'error' }) }
</script>

<template>
  <section class="chat-session-view" data-testid="chat-session-view" aria-label="Chat session">
    <WorkspacePaneToolbar :title="sessionID.slice(0, 8)" :full-title="sessionID" />
    <MessageTimeline :snapshot="controller.snapshot.value" :loading="controller.loading.value" :error="controller.error.value" @load-more="controller.loadMore" @retry="controller.loadInitial" @revert="revert" @fork="fork" @expanded="controller.setExpanded" />
    <div class="chat-session-view__composer"><ChatComposer v-model="controller.draft.value" :mutation="controller.mutation.value" @submit="send" @abort="controller.abort" /></div>
  </section>
</template>

<style scoped>
.chat-session-view { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; height: 100%; min-height: 0; background: var(--surface); }
.chat-session-view__title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-session-view__composer { padding: var(--sp-2) 0 var(--sp-4); border-top: 1px solid var(--outline-variant); background: var(--surface); }
</style>
