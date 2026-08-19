<script setup lang="ts">
import { computed } from 'vue'
import type { ProviderEntry, SessionSkeleton } from '../../api/protocol'
import type { MessageRow } from '../chat/ChatMessageList.vue'
import UsageRing, { type UsageTokenDetails } from './UsageRing.vue'

const props = defineProps<{
  session: SessionSkeleton | null
  messages: MessageRow[]
  providers: ProviderEntry[]
}>()

interface ContextUsage {
  tokens: UsageTokenDetails
  limit: number
}

function stringField(source: Record<string, unknown> | null, key: string): string | null {
  const value = source?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

const sessionRecord = computed<Record<string, unknown> | null>(() => props.session ?? null)
const sessionName = computed(() => {
  const title = stringField(sessionRecord.value, 'title')
  return title ?? props.session?.id.slice(0, 8) ?? '—'
})
const sessionAgent = computed(() => stringField(sessionRecord.value, 'agent') ?? '—')
const sessionModel = computed(
  () =>
    stringField(sessionRecord.value, 'modelID') ??
    stringField(sessionRecord.value, 'model') ??
    '—',
)

const contextUsage = computed<ContextUsage | null>(() => {
  let sample: MessageRow | undefined
  for (let index = props.messages.length - 1; index >= 0; index -= 1) {
    const row = props.messages[index]
    if (row.role === 'assistant' && row.tokens && row.tokens.total > 0) {
      sample = row
      break
    }
  }

  if (!sample?.providerID || !sample.model || !sample.tokens) return null
  const provider = props.providers.find((entry) => entry.id === sample.providerID)
  const model = provider?.models.find((entry) => entry.id === sample.model)
  const limit = model?.limit.context
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return null

  return { tokens: sample.tokens, limit }
})
</script>

<template>
  <div class="context-tab">
    <section class="context-card context-session-card">
      <h3>会话信息</h3>
      <div class="context-kv-grid">
        <span>会话名称</span>
        <strong data-testid="context-session-name">{{ sessionName }}</strong>
        <span>agent</span>
        <strong data-testid="context-session-agent">{{ sessionAgent }}</strong>
        <span>模型</span>
        <strong data-testid="context-session-model">{{ sessionModel }}</strong>
        <span class="context-usage-label">上下文长度</span>
        <UsageRing
          v-if="contextUsage"
          :usage="contextUsage.tokens"
          :limit="contextUsage.limit"
        />
        <strong v-else data-testid="context-usage-missing">—</strong>
      </div>
    </section>
  </div>
</template>

<style scoped>
.context-tab {
  display: grid;
  gap: 10px;
  padding: 12px;
}

.context-card {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  padding: 12px;
}

.context-card h3 {
  margin: 0 0 10px;
  color: var(--on-surface);
  font-size: var(--fs-small);
}

.context-kv-grid {
  display: grid;
  grid-template-columns: minmax(5rem, auto) minmax(0, 1fr);
  gap: 7px 10px;
  align-items: baseline;
  font-size: var(--fs-small);
}

.context-kv-grid > span {
  color: var(--on-surface-variant);
}

.context-kv-grid > strong {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--on-surface);
  text-align: right;
}

.context-usage-label {
  align-self: start;
  padding-top: 4px;
}
</style>
