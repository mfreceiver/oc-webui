<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { getExpand } from '../api/endpoints'
import { errorCopy } from '../api/errorCopy'
import { V3_WIRE_VERSION, type ApiMode, type ExpandFragmentResponse, type ExpandRef } from '../api/protocol'

const props = withDefaults(defineProps<{
  sessionId: string
  directory: string
  expandRef: ExpandRef
  mode?: ApiMode
  /** Request-level selected wire version; defaults to B5a v3. */
  selectedWireVersion?: number
  /** A live part cannot be expanded until the authoritative snapshot exists. */
  streaming?: boolean
}>(), { selectedWireVersion: V3_WIRE_VERSION, streaming: false })

const emit = defineEmits<{
  expanded: [response: ExpandFragmentResponse]
}>()

type State = 'idle' | 'loading' | 'failed' | 'exhausted' | 'expanded'
const state = ref<State>('idle')
const failure = ref<string | null>(null)
const response = ref<ExpandFragmentResponse | null>(null)

const effectiveState = computed<State>(() => props.streaming && (state.value === 'idle' || state.value === 'failed') ? 'idle' : state.value)

function refSnapshot(expandRef: ExpandRef): string {
  return `${expandRef.category}|${expandRef.messageID}|${expandRef.partID ?? ''}|${expandRef.href}`
}

watch(() => refSnapshot(props.expandRef), () => {
  // A digest/resync can replace the href while a request is in flight. Never
  // let that response paint the new projection; require an explicit retry.
  state.value = 'idle'
  failure.value = null
  response.value = null
})

function isTooLarge(error: unknown): boolean {
  const candidate = error as { code?: unknown; httpStatus?: unknown }
  return candidate.code === 'expand_fragment_too_large' || candidate.httpStatus === 413
}

async function expand(): Promise<void> {
  if (props.streaming || state.value === 'loading' || state.value === 'expanded' || state.value === 'exhausted') return
  state.value = 'loading'
  failure.value = null
  const snapshot = refSnapshot(props.expandRef)
  try {
    const result = await getExpand(
      props.sessionId,
      props.expandRef.category,
      props.expandRef.messageID,
      props.expandRef.partID,
       { directory: props.directory, mode: props.mode, wireVersion: props.selectedWireVersion },
    )
    if (snapshot !== refSnapshot(props.expandRef)) {
      state.value = 'idle'
      return
    }
    response.value = result
    state.value = 'expanded'
    emit('expanded', result)
  } catch (error) {
    if (snapshot !== refSnapshot(props.expandRef)) {
      state.value = 'idle'
      return
    }
    if (isTooLarge(error)) {
      state.value = 'exhausted'
      failure.value = '内容超过可展开大小限制，暂时无法展开。'
    } else {
      state.value = 'failed'
      failure.value = errorCopy(error)
    }
  }
}

function fragmentText(): string {
  const data = response.value?.data as Record<string, unknown> | undefined
  if (data === undefined) return ''
  for (const key of ['text', 'output', 'error', 'snapshot', 'url']) {
    if (typeof data[key] === 'string') return data[key] as string
  }
  return JSON.stringify(data, null, 2)
}

const isText = computed(() => props.expandRef.category === 'part_text' || props.expandRef.category === 'part_reasoning')
</script>

<template>
  <section class="expand-card" data-testid="expand-card" :data-state="effectiveState">
    <template v-if="effectiveState === 'expanded'">
      <!-- The parent also receives the response and may replace the source part. -->
      <div v-if="isText" class="expand-card__text" data-testid="expand-result-text">{{ fragmentText() }}</div>
      <pre v-else class="expand-card__pre" data-testid="expand-result-pre">{{ fragmentText() }}</pre>
    </template>
    <template v-else-if="effectiveState === 'failed'">
      <span data-testid="expand-error">展开失败：{{ failure }}</span>
      <button type="button" data-testid="expand-retry" @click="expand">重试</button>
    </template>
    <template v-else-if="effectiveState === 'exhausted'">
      <span data-testid="expand-exhausted">{{ failure }}</span>
    </template>
    <template v-else>
      <span v-if="props.streaming" data-testid="expand-skeleton">内容生成中…</span>
      <button
        v-else
        type="button"
        data-testid="expand-action"
        :disabled="effectiveState === 'loading'"
        @click="expand"
      >
        {{ effectiveState === 'loading' ? '加载中…' : '展开完整内容' }}
      </button>
    </template>
  </section>
</template>

<style scoped>
/* §3.5 工具卡族换 token：surfaceVariant 半透明底、6px 圆角、虚线换 outlineVariant。 */
.expand-card {
  padding: 6px 10px;
  border: 1px dashed var(--outline-variant);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--surface-variant) 50%, transparent);
  color: var(--on-surface);
  font-size: var(--fs-small);
}
.expand-card button {
  margin-left: var(--sp-2);
  font: inherit;
  font-size: var(--fs-small);
  color: var(--primary);
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
}
.expand-card button:disabled { cursor: default; opacity: 0.6; }
.expand-card__text { white-space: pre-wrap; overflow-wrap: anywhere; }
.expand-card__pre {
  margin: 0;
  padding: var(--sp-2);
  border-radius: var(--r-xs);
  background: var(--surface-c);
  font-family: var(--font-mono);
  font-size: var(--fs-small);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
