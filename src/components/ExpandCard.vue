<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { getExpand, getMessageFull, snapshotMode } from '../api/endpoints'
import { errorCopy } from '../api/errorCopy'
import { expandCapabilityGate, extractFullPartText, isThinRouteNotFound } from '../api/readiness'
import type { ExpandFragmentResponse, ExpandRef } from '../api/protocol'
import ToolCardShell from './chat/ToolCardShell.vue'
import { IconArticle } from './chat/icons'

const props = withDefaults(defineProps<{
  sessionId: string
  directory: string
  expandRef: ExpandRef
  /** A live part cannot be expanded until the authoritative snapshot exists. */
  streaming?: boolean
}>(), { streaming: false })

const emit = defineEmits<{
  expanded: [response: ExpandFragmentResponse]
}>()

type State = 'idle' | 'loading' | 'failed' | 'exhausted' | 'expanded' | 'unavailable'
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
  // F-008 expand 能力门：不可用/矛盾 → 不发送 expand 请求，确定性降级（无重试）。
  if (!expandCapabilityGate(snapshotMode()).enabled) {
    state.value = 'unavailable'
    failure.value = '当前服务未开放内容展开能力。'
    return
  }
  state.value = 'loading'
  failure.value = null
  const snapshot = refSnapshot(props.expandRef)
  try {
    const result = await getExpand(
      props.sessionId,
      props.expandRef.category,
      props.expandRef.messageID,
      props.expandRef.partID,
      { directory: props.directory },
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
      return
    }
    // F-008 防御分支：404 thin_route_not_found（旧 sidecar 未挂 expand 路由）
    // → 回退 /full 整消息读取并本地提取 part 文本；提取不到走确定性降级。
    if (isThinRouteNotFound(error)) {
      try {
        const full = await getMessageFull(props.sessionId, props.expandRef.messageID, props.directory)
        if (snapshot !== refSnapshot(props.expandRef)) {
          state.value = 'idle'
          return
        }
        const text = extractFullPartText(full, props.expandRef.partID)
        if (text !== null) {
          response.value = {
            category: props.expandRef.category,
            messageID: props.expandRef.messageID,
            partID: props.expandRef.partID,
            data: { text },
          } as ExpandFragmentResponse
          state.value = 'expanded'
          return
        }
        state.value = 'unavailable'
        failure.value = '当前服务暂不支持该内容展开。'
        return
      } catch {
        if (snapshot !== refSnapshot(props.expandRef)) {
          state.value = 'idle'
          return
        }
        state.value = 'failed'
        failure.value = '展开失败（旧服务路由），请稍后重试。'
        return
      }
    }
    state.value = 'failed'
    failure.value = errorCopy(error)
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
const cardStatus = computed<'success' | 'error' | 'running' | 'pending'>(() => {
  if (effectiveState.value === 'expanded') return 'success'
  if (effectiveState.value === 'failed' || effectiveState.value === 'exhausted' || effectiveState.value === 'unavailable') return 'error'
  if (effectiveState.value === 'loading') return 'running'
  return 'pending'
})
</script>

<template>
  <!-- 省略内容也沿用工具卡信息头；详情只在请求完成后挂载。 -->
  <section
    class="expand-card"
    data-testid="expand-card"
    :data-state="effectiveState"
    :role="effectiveState === 'idle' ? 'button' : undefined"
    :tabindex="effectiveState === 'idle' ? 0 : undefined"
    :aria-busy="effectiveState === 'loading'"
    @click="expand"
    @keydown.enter.prevent="expand"
    @keydown.space.prevent="expand"
  >
    <ToolCardShell
      :icon="IconArticle"
      title="已省略内容"
      :status="cardStatus"
      :expanded="effectiveState === 'expanded'"
      :chevron="effectiveState === 'idle' || effectiveState === 'loading'"
    >
      <template #preview>
        <span v-if="props.streaming" data-testid="expand-skeleton">内容生成中…</span>
        <span v-else-if="effectiveState === 'loading'" data-testid="expand-loading">加载中…</span>
        <template v-else-if="effectiveState === 'failed'">
          <span data-testid="expand-error">展开失败：{{ failure }}</span>
          <button type="button" data-testid="expand-retry" @click.stop="expand">重试</button>
        </template>
        <span v-else-if="effectiveState === 'exhausted'" data-testid="expand-exhausted">{{ failure }}</span>
        <!-- F-008 确定性降级：能力不可用/矛盾——无重试（重试无意义）。 -->
        <span v-else-if="effectiveState === 'unavailable'" data-testid="expand-unavailable">{{ failure }}</span>
        <span v-else class="expand-card__hint" data-testid="expand-hint">点击加载完整内容</span>
      </template>
      <template #detail>
        <!-- The parent also receives the response and may replace the source part. -->
        <div v-if="isText" class="expand-card__text" data-testid="expand-result-text">{{ fragmentText() }}</div>
        <pre v-else class="expand-card__pre" data-testid="expand-result-pre">{{ fragmentText() }}</pre>
      </template>
    </ToolCardShell>
  </section>
</template>

<style scoped>
/* 两态均占满正文列；容器外观由 ToolCardShell 单源提供。 */
.expand-card {
  width: 100%;
}
.expand-card[data-state='idle'],
.expand-card[data-state='loading'] {
  cursor: pointer;
}
.expand-card[data-state='idle']:hover :deep(.tool-card),
.expand-card[data-state='loading']:hover :deep(.tool-card) {
  background: color-mix(in srgb, var(--surface-c) 50%, transparent);
}
.expand-card[data-state='idle']:focus-visible {
  outline: none;
}
.expand-card[data-state='idle']:focus-visible :deep(.tool-card) {
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}
.expand-card[data-state='expanded'] {
  width: 100%;
}
.expand-card__hint {
  color: var(--primary);
}
.expand-card :deep(.tool-card__preview) button {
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
  background: color-mix(in srgb, var(--surface-c) 50%, transparent);
  font-family: var(--font-mono);
  font-size: var(--fs-small);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
