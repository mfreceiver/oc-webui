<script setup lang="ts">
import type { SessionLastError } from '../../api/contracts'

defineProps<{ error: SessionLastError; retrying?: boolean }>()
defineEmits<{ retry: [] }>()
</script>

<template>
  <aside class="provider-error" role="alert" data-testid="provider-error-banner">
    <div class="provider-error__copy">
      <strong>{{ error.provider ? `${error.provider} · ${error.name}` : error.name }}</strong>
      <span>{{ error.message }}</span>
      <small v-if="error.model || error.retryAfter">
        <template v-if="error.model">模型：{{ error.model }}</template>
        <template v-if="error.model && error.retryAfter"> · </template>
        <template v-if="error.retryAfter">建议 {{ error.retryAfter }} 秒后重试</template>
      </small>
    </div>
    <button type="button" data-testid="provider-error-retry" :disabled="retrying" @click="$emit('retry')">
      {{ retrying ? '同步中…' : '重新同步' }}
    </button>
  </aside>
</template>

<style scoped>
.provider-error { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); width: min(860px, calc(100% - var(--sp-6))); margin: 0 auto var(--sp-2); padding: var(--sp-2) var(--sp-3); border: 1px solid color-mix(in srgb, var(--error) 35%, var(--outline-variant)); border-radius: var(--r-md); background: var(--error-container); color: var(--on-error-container); }
.provider-error__copy { display: grid; gap: var(--sp-0); min-width: 0; font-size: var(--fs-small); }
.provider-error__copy span, .provider-error__copy small { overflow-wrap: anywhere; }
.provider-error button { flex: none; min-height: var(--control-height); padding: 0 var(--sp-3); border: 1px solid currentColor; border-radius: var(--r-md); background: transparent; color: inherit; cursor: pointer; }
.provider-error button:disabled { opacity: var(--opacity-disabled); cursor: default; }
</style>
