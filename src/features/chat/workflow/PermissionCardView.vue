<script setup lang="ts">
import { computed, inject } from 'vue'
import type { PermissionReply } from '../../../api/contracts'
import type { WorkflowRequest } from '../../../state/domain'
import ActionCard from '../../../ui/cards/ActionCard.vue'
import { WORKSPACE_CONTROLLERS } from '../../workspace/useWorkspaceControllers'

const props = defineProps<{ requestKey: string }>()
const workspace = inject(WORKSPACE_CONTROLLERS)
if (workspace === undefined) throw new Error('PermissionCardView requires WorkspaceControllers')
const workflow = workspace.workflow

const request = computed<Extract<WorkflowRequest, { kind: 'permission' }> | null>(() => {
  const value = workflow.snapshot.value.requests[props.requestKey]
  return value?.kind === 'permission' && value.status !== 'resolved' ? value : null
})
const resolving = computed(() => request.value?.status === 'resolving')
const metadata = computed(() => Object.entries(request.value?.entry.metadata ?? {}).filter(([, value]) =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean',
))

async function answer(reply: PermissionReply): Promise<void> {
  const current = request.value
  if (current === null || resolving.value) return
  try { await workflow.replyPermission(current.directory, current.id, reply) } catch { /* store exposes failure */ }
}
</script>

<template>
  <ActionCard
    v-if="request"
    class="qa-card"
    data-testid="permission-card"
    :title="request.entry.permission"
    badge="权限"
    :meta="request.directory"
    v-bind="request.error === null ? {} : { error: request.error }"
  >
    <div class="qa-permission">
      <code v-for="pattern in request.entry.patterns" :key="pattern" class="qa-pattern">{{ pattern }}</code>
      <dl v-if="metadata.length > 0" class="qa-metadata">
        <template v-for="([key, value]) in metadata" :key="key">
          <dt>{{ key }}</dt><dd>{{ value }}</dd>
        </template>
      </dl>
    </div>
    <template #footer>
      <button type="button" class="qa-button qa-button--primary" data-testid="permission-once" :disabled="resolving" @click="answer('once')">仅本次</button>
      <button v-if="request.entry.always.length > 0" type="button" class="qa-button" data-testid="permission-always" :disabled="resolving" @click="answer('always')">始终允许</button>
      <button type="button" class="qa-button qa-button--danger" data-testid="permission-deny" :disabled="resolving" @click="answer('reject')">拒绝</button>
    </template>
  </ActionCard>
</template>

<style scoped>
.qa-card { width: 100%; }
.qa-permission { display: grid; gap: var(--sp-2); }
.qa-pattern { display: block; padding: var(--sp-2); border-radius: var(--r-md); background: var(--surface-variant); color: var(--on-surface); white-space: pre-wrap; overflow-wrap: anywhere; }
.qa-metadata { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--sp-1) var(--sp-3); margin: 0; font-size: var(--fs-small); }
.qa-metadata dt { color: var(--on-surface-variant); }
.qa-metadata dd { margin: 0; overflow-wrap: anywhere; }
.qa-button { min-height: var(--control-height); padding: 0 var(--sp-3); border: 1px solid var(--outline-variant); border-radius: var(--r-md); background: var(--surface); color: var(--on-surface); cursor: pointer; }
.qa-button--primary { border-color: transparent; background: var(--primary); color: var(--on-primary); }
.qa-button--danger { color: var(--error); }
.qa-button:disabled { opacity: var(--opacity-disabled); cursor: default; }
</style>
