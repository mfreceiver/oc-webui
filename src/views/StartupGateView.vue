<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { assertV4Service } from '../api/bootstrap'

const phase = ref<'checking' | 'ready' | 'failed'>('checking')
const error = ref<string | null>(null)
const running = ref(false)
let controller: AbortController | null = null

async function check(): Promise<void> {
  if (running.value) return
  controller?.abort()
  controller = new AbortController()
  running.value = true
  phase.value = 'checking'
  error.value = null
  try {
    await assertV4Service(controller.signal)
    if (!controller.signal.aborted) phase.value = 'ready'
  } catch (cause) {
    if (controller.signal.aborted) return
    error.value = cause instanceof Error ? cause.message : String(cause)
    phase.value = 'failed'
  } finally {
    running.value = false
  }
}

onMounted(() => { void check() })
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <slot v-if="phase === 'ready'" />
  <RouterView v-if="phase === 'ready'" />
  <main v-else class="startup-gate">
    <h1 class="startup-gate__wordmark">oc-webui</h1>
    <section v-if="phase === 'checking'" data-testid="startup-checking" aria-live="polite"><p>正在连接 v4 sidecar…</p></section>
    <section v-else class="startup-gate__failure">
      <h2>启动自检失败</h2>
      <p role="alert">无法连接 sidecar：{{ error }}</p>
      <button type="button" data-testid="startup-retry" :disabled="running" @click="check">{{ running ? '检测中…' : '重新检测' }}</button>
    </section>
  </main>
</template>

<style scoped>
.startup-gate { max-width: 72rem; margin: 0 auto; padding: var(--sp-6); color: var(--on-surface); }
.startup-gate__wordmark { margin: 0 0 var(--sp-4); font-size: var(--fs-title); }
.startup-gate__failure { display: grid; gap: var(--sp-3); }
.startup-gate__failure h2, .startup-gate__failure p { margin: 0; }
.startup-gate__failure button { justify-self: start; padding: var(--sp-2) var(--sp-4); border: 1px solid var(--outline-variant); border-radius: var(--r-md); color: var(--primary); background: var(--surface); }
</style>
