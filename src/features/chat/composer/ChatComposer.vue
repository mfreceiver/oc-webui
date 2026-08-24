<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useCatalogs, useModelCatalog } from '../../../composables/useResourceQueries'
import MenuItem from '../../../ui/overlays/MenuItem.vue'
import MenuRoot from '../../../ui/overlays/MenuRoot.vue'
import type { ComposerModelSelection } from './useComposerPreferences'

const props = defineProps<{
  mutation: 'idle' | 'sending' | 'reverting' | 'forking' | 'aborting'
  agentName: string | null
  selectedModel: ComposerModelSelection | null
}>()
const emit = defineEmits<{
  submit: []
  abort: []
  'select-agent': [agent: string | null]
  'select-model': [model: ComposerModelSelection | null]
}>()
const model = defineModel<string>({ required: true })
const catalogs = useCatalogs()
const modelCatalog = useModelCatalog()
const agentOpen = ref(false)
const modelOpen = ref(false)
const commandOpen = ref(false)

const busy = computed(() => props.mutation !== 'idle')
const commandQuery = computed(() => /^\/([^\s]*)$/.exec(model.value)?.[1]?.toLowerCase() ?? null)
const commandMatches = computed(() => commandQuery.value === null ? [] : catalogs.commands.value
  .filter((command) => command.name.toLowerCase().includes(commandQuery.value ?? ''))
  .slice(0, 8))
const selectedModelLabel = computed(() => {
  if (props.selectedModel === null) return '模型'
  const provider = modelCatalog.providers.value.find((candidate) => candidate.id === props.selectedModel?.providerID)
  return provider?.models.find((candidate) => candidate.id === props.selectedModel?.modelID)?.name ?? props.selectedModel.modelID
})

watch([commandQuery, commandMatches], ([query, matches]) => {
  commandOpen.value = query !== null && matches.length > 0
}, { immediate: true })
onMounted(() => { void catalogs.load(); void modelCatalog.ensure() })

function chooseCommand(name: string): void {
  model.value = `/${name} `
  commandOpen.value = false
}
function submit(): void {
  if (busy.value || model.value.trim() === '') return
  emit('submit')
}
</script>

<template>
  <form class="composer" :class="{ 'composer--busy': mutation !== 'idle' }" @submit.prevent="submit">
    <div class="composer__selectors">
      <MenuRoot :open="agentOpen" @update:open="agentOpen = $event">
        <template #trigger>
          <button
            type="button"
            class="composer__selector"
            :class="{ 'composer__selector--open': agentOpen }"
            data-testid="agent-trigger"
            :aria-expanded="agentOpen"
            @click="agentOpen = !agentOpen"
          >
            <span class="composer__selector-label">{{ agentName || 'Agent' }}</span>
            <svg class="composer__selector-chevron" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" />
            </svg>
          </button>
        </template>
        <MenuItem data-testid="agent-option-default" @select="emit('select-agent', null); agentOpen = false">默认 Agent</MenuItem>
        <MenuItem v-for="agent in catalogs.agents.value" :key="agent.name" :data-testid="`agent-option-${agent.name}`" @select="emit('select-agent', agent.name); agentOpen = false">
          <span class="composer__menu-copy">
            <span>{{ agent.name }}</span><small v-if="agent.description">{{ agent.description }}</small>
          </span>
        </MenuItem>
      </MenuRoot>
      <MenuRoot :open="modelOpen" @update:open="modelOpen = $event">
        <template #trigger>
          <button
            type="button"
            class="composer__selector"
            :class="{ 'composer__selector--open': modelOpen }"
            data-testid="model-trigger"
            :aria-expanded="modelOpen"
            @click="modelOpen = !modelOpen"
          >
            <span class="composer__selector-label">{{ selectedModelLabel }}</span>
            <svg class="composer__selector-chevron" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" />
            </svg>
          </button>
        </template>
        <MenuItem data-testid="model-option-default" @select="emit('select-model', null); modelOpen = false">默认模型</MenuItem>
        <template v-for="provider in modelCatalog.providers.value" :key="provider.id">
          <MenuItem v-for="entry in provider.models" :key="`${provider.id}:${entry.id}`" :data-testid="`model-option-${provider.id}-${entry.id}`" @select="emit('select-model', { providerID: provider.id, modelID: entry.id }); modelOpen = false">
            <span class="composer__menu-copy">{{ provider.name }} · {{ entry.name }}</span>
          </MenuItem>
        </template>
      </MenuRoot>
    </div>

    <div class="composer__input-shell">
      <MenuRoot :open="commandOpen" @update:open="commandOpen = $event">
        <template #trigger>
          <textarea
            v-model="model"
            class="composer__textarea"
            rows="1"
            placeholder="Message…"
            aria-label="Message"
            :disabled="mutation === 'aborting'"
            @keydown.esc="commandOpen = false"
          />
        </template>
        <template v-if="commandOpen">
          <MenuItem v-for="command in commandMatches" :key="command.name" :data-testid="`command-option-${command.name}`" @select="chooseCommand(command.name)">
            <span class="composer__menu-copy">
              <span>/{{ command.name }}</span><small v-if="command.description">{{ command.description }}</small>
            </span>
          </MenuItem>
        </template>
      </MenuRoot>

      <div class="composer__actions">
        <button
          v-if="mutation === 'idle'"
          type="submit"
          class="composer__action composer__action--send"
          :disabled="model.trim() === ''"
          aria-label="Send message"
          title="Send message"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" /></svg>
        </button>
        <button
          v-else-if="mutation !== 'aborting'"
          type="button"
          class="composer__action composer__action--stop"
          aria-label="Stop generation"
          title="Stop generation"
          @click="emit('abort')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6h12v12H6z" /></svg>
        </button>
        <button
          v-else
          type="button"
          class="composer__action composer__action--stop composer__action--stopping"
          disabled
          aria-label="Stopping generation"
          title="Stopping generation"
        >
          <span class="composer__stopping-indicator" aria-hidden="true" />
        </button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.composer {
  width: min(860px, calc(100% - var(--sp-6)));
  margin: 0 auto var(--sp-3);
  padding: var(--sp-2);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-xl);
  background: linear-gradient(145deg, var(--surface-raised), var(--surface-c-low));
  box-shadow: var(--elev-1);
  transition:
    border-color var(--dur-quick) var(--ease-out),
    box-shadow var(--dur-quick) var(--ease-out),
    background-color var(--dur-quick) var(--ease-out);
}

.composer:hover {
  border-color: var(--outline);
}

.composer:focus-within {
  border-color: var(--primary);
  box-shadow: var(--elev-1), 0 0 0 3px var(--focus-ring-color);
}

.composer__selectors {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-1);
}

.composer__selector {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  min-width: 0;
  min-height: 28px;
  padding: 0 var(--sp-2) 0 var(--sp-3);
  border: 1px solid transparent;
  border-radius: var(--r-pill);
  background: var(--surface-c);
  color: var(--on-surface-variant);
  font: inherit;
  font-size: var(--fs-small);
  font-weight: var(--fw-medium);
  line-height: var(--lh-none);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.composer__selector:hover,
.composer__selector--open {
  border-color: var(--outline-variant);
  background: var(--surface-c-high);
  color: var(--on-surface);
}

.composer__selector:active { transform: scale(0.97); }

.composer__selector:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}

.composer__selector-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.composer__selector-chevron {
  flex: none;
  width: var(--icon-xs);
  height: var(--icon-xs);
  fill: currentColor;
  transition: transform var(--dur-fast) var(--ease-out);
}

.composer__selector--open .composer__selector-chevron { transform: rotate(180deg); }

.composer__menu-copy {
  display: grid;
  min-width: 0;
  gap: var(--sp-0);
}

.composer__menu-copy small {
  color: var(--on-surface-variant);
  font-size: var(--fs-caption);
  line-height: var(--lh-tight);
}

.composer__input-shell {
  display: flex;
  align-items: flex-end;
  gap: var(--sp-2);
  min-width: 0;
  padding: var(--sp-0) var(--sp-0) var(--sp-0) var(--sp-3);
  border: 1px solid transparent;
  border-radius: var(--r-lg);
  background: var(--surface-c);
  transition:
    background-color var(--dur-quick) var(--ease-out),
    border-color var(--dur-quick) var(--ease-out);
}

.composer__input-shell:focus-within {
  border-color: color-mix(in srgb, var(--primary) 40%, var(--outline-variant));
  background: var(--surface);
}

.composer--busy .composer__input-shell { background: var(--surface-c-low); }

.composer__input-shell > :deep(.popover-root) { flex: 1; min-width: 0; }

.composer__textarea {
  box-sizing: border-box;
  field-sizing: content;
  display: block;
  width: 100%;
  min-height: var(--control-height);
  max-height: min(35vh, 280px);
  padding: var(--sp-2) 0;
  resize: none;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--on-surface);
  font: inherit;
  font-size: var(--fs-body);
  line-height: var(--lh-body);
}

.composer__textarea::placeholder {
  color: var(--on-surface-variant);
  opacity: 0.78;
}

.composer__textarea:disabled {
  color: var(--on-surface-variant);
  cursor: wait;
}

.composer__actions {
  display: flex;
  flex: none;
  align-items: center;
  padding: var(--sp-0);
}

.composer__action {
  display: grid;
  width: var(--control-height);
  height: var(--control-height);
  place-items: center;
  border: 0;
  border-radius: var(--r-pill);
  box-shadow: var(--elev-1);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.composer__action svg {
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: currentColor;
}

.composer__action--send {
  background: var(--primary);
  color: var(--on-primary);
}

.composer__action--send:not(:disabled):hover {
  background: color-mix(in srgb, var(--primary) 86%, black);
  box-shadow: var(--elev-2);
  transform: translateY(-1px);
}

.composer__action--send:not(:disabled):active {
  transform: scale(0.92);
}

.composer__action--stop {
  background: var(--error);
  color: var(--on-error);
}

.composer__action--stop:not(:disabled):hover {
  box-shadow: var(--elev-2);
  filter: brightness(1.06);
  transform: translateY(-1px);
}

.composer__action--stop:not(:disabled):active { transform: scale(0.92); }

.composer__action:focus-visible {
  outline: none;
  box-shadow: var(--elev-1), 0 0 0 2px var(--focus-ring-color);
}

.composer__action:disabled {
  background: var(--surface-c-high);
  color: var(--on-surface-variant);
  box-shadow: none;
  cursor: default;
}

.composer__action--stopping { position: relative; }

.composer__stopping-indicator {
  width: var(--icon-sm);
  height: var(--icon-sm);
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: var(--r-pill);
  animation: composer-stopping 800ms linear infinite;
}

@keyframes composer-stopping { to { transform: rotate(360deg); } }

@media (max-width: 560px) {
  .composer {
    width: min(860px, calc(100% - var(--sp-4)));
    padding: var(--sp-1);
  }

  .composer__selectors { padding: var(--sp-1); }

  .composer__selector {
    flex: 1 1 auto;
    justify-content: space-between;
    max-width: 100%;
  }

  .composer__input-shell { padding-left: var(--sp-2); }
}
</style>
