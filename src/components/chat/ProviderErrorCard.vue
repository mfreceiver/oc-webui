<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { errorCopy } from '../../api/errorCopy'
import { ApiError } from '../../api/client'
import type { ProviderErrorShape } from '../../api/protocol'

const props = withDefaults(defineProps<{
  error: ProviderErrorShape | string
  resend?: boolean
  testid?: string
}>(), { resend: false, testid: 'provider-error-banner' })

const emit = defineEmits<{ resend: [] }>()
const detailsOpen = ref(false)
const now = ref(Date.now())
const startedAt = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined

function clearRetryTimer(): void {
  if (timer !== undefined) clearInterval(timer)
  timer = undefined
}

const structured = computed<ProviderErrorShape | null>(() =>
  typeof props.error === 'object' && props.error !== null && typeof props.error.code === 'string'
    ? props.error
    : null,
)
const copy = computed(() => {
  if (structured.value !== null) {
    const { code, message } = structured.value
    const localized = errorCopy(new ApiError({ code, message: message ?? code, httpStatus: 0 }))
    return localized.startsWith('发生未知错误') ? (message || '调用失败，请稍后重试') : localized
  }
  return props.error
})
const retryRemaining = computed(() => {
  const seconds = structured.value?.retryAfter
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return null
  return Math.max(0, Math.ceil(seconds - (now.value - startedAt.value) / 1000))
})

watch(
  () => props.error,
  () => {
    clearRetryTimer()
    startedAt.value = Date.now()
    now.value = startedAt.value
    const seconds = structured.value?.retryAfter
    if (typeof seconds === 'number' && Number.isFinite(seconds)) {
      timer = setInterval(() => { now.value = Date.now() }, 1_000)
    }
  },
  { immediate: true },
)
onUnmounted(clearRetryTimer)

const hasDetails = computed(() => {
  const error = structured.value
  return error !== null && (error.provider !== undefined || error.model !== undefined || error.quotaResetAt !== undefined)
})
function formatReset(value: number | string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN')
}
</script>

<template>
  <div class="provider-error" :data-testid="testid" role="alert">
    <span>{{ copy }}</span>
    <span v-if="retryRemaining !== null" class="provider-error__retry-after">
      {{ retryRemaining > 0 ? `${retryRemaining} 秒后可重试` : '可重试' }}
    </span>
    <button
      v-if="hasDetails"
      type="button"
      class="provider-error__details-toggle"
      data-testid="provider-error-details-toggle"
      :aria-expanded="detailsOpen"
      @click="detailsOpen = !detailsOpen"
    >查看详情</button>
    <button v-if="resend" type="button" class="provider-error__resend" data-testid="status-resend" @click="emit('resend')">重发</button>
    <dl v-if="detailsOpen && structured" class="provider-error__details" data-testid="provider-error-details">
      <template v-if="structured.provider"><dt>Provider</dt><dd>{{ structured.provider }}</dd></template>
      <template v-if="structured.model"><dt>模型</dt><dd>{{ structured.model }}</dd></template>
      <template v-if="structured.quotaResetAt !== undefined"><dt>限额重置</dt><dd>{{ formatReset(structured.quotaResetAt) }}</dd></template>
    </dl>
  </div>
</template>

<style scoped>
.provider-error { padding: var(--sp-2) var(--sp-3); font-size: var(--fs-small); color: var(--on-error-container); background: var(--error-container); border-radius: var(--r-md); }
.provider-error__retry-after { margin-left: var(--sp-2); }
.provider-error button { margin-left: var(--sp-2); padding: var(--sp-0) var(--sp-2); font-size: var(--fs-caption); color: var(--on-surface); border: 1px solid var(--outline-variant); border-radius: var(--r-sm); background: var(--surface); }
.provider-error__details { display: grid; grid-template-columns: auto 1fr; gap: var(--sp-0) var(--sp-2); margin: var(--sp-2) 0 0; }
.provider-error__details dt { color: var(--on-error-container); opacity: .75; }
.provider-error__details dd { margin: 0; overflow-wrap: anywhere; }
</style>
