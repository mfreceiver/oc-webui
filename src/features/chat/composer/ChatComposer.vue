<script setup lang="ts">
import type { ChatMutation } from '../controllers/useChatSessionController'

const model = defineModel<string>({ required: true })
const props = defineProps<{ mutation: ChatMutation }>()
const emit = defineEmits<{ submit: []; abort: [] }>()
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); emit('submit') }
}
</script>

<template>
  <form class="composer" @submit.prevent="emit('submit')">
    <textarea v-model="model" rows="1" placeholder="Message…" aria-label="Message" :disabled="mutation !== 'idle' && mutation !== 'sending'" @keydown="onKeydown" />
    <button v-if="mutation === 'sending'" type="button" class="composer__abort" @click="emit('abort')">Stop</button>
    <button v-else type="submit" class="composer__send" :disabled="model.trim() === '' || mutation !== 'idle'">Send</button>
  </form>
</template>

<style scoped>
.composer { display: flex; align-items: end; gap: var(--sp-2); width: min(860px, calc(100% - var(--sp-6))); margin: 0 auto; padding: var(--sp-3); border: 1px solid var(--outline-variant); border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--elev-1); }
.composer textarea { field-sizing: content; flex: 1; min-height: 28px; max-height: 220px; resize: none; border: 0; outline: 0; background: transparent; color: var(--on-surface); font: inherit; line-height: 1.45; }
.composer button { min-height: 34px; padding: 0 var(--sp-3); border: 0; border-radius: var(--r-md); cursor: pointer; }
.composer__send { background: var(--primary); color: var(--on-primary); }
.composer__abort { background: var(--error); color: var(--on-error); }
.composer button:disabled { opacity: var(--opacity-disabled); cursor: default; }
</style>
