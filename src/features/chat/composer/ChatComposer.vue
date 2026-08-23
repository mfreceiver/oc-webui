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
  <form class="composer" @submit.prevent="submit">
    <div class="composer__selectors">
      <MenuRoot :open="agentOpen" @update:open="agentOpen = $event">
        <template #trigger>
          <button type="button" class="composer__selector" data-testid="agent-trigger" :aria-expanded="agentOpen" @click="agentOpen = !agentOpen">{{ agentName || 'Agent' }}</button>
        </template>
        <MenuItem data-testid="agent-option-default" @select="emit('select-agent', null); agentOpen = false">默认 Agent</MenuItem>
        <MenuItem v-for="agent in catalogs.agents.value" :key="agent.name" :data-testid="`agent-option-${agent.name}`" @select="emit('select-agent', agent.name); agentOpen = false">
          <span>{{ agent.name }}</span><small v-if="agent.description">{{ agent.description }}</small>
        </MenuItem>
      </MenuRoot>
      <MenuRoot :open="modelOpen" @update:open="modelOpen = $event">
        <template #trigger>
          <button type="button" class="composer__selector" data-testid="model-trigger" :aria-expanded="modelOpen" @click="modelOpen = !modelOpen">{{ selectedModelLabel }}</button>
        </template>
        <MenuItem data-testid="model-option-default" @select="emit('select-model', null); modelOpen = false">默认模型</MenuItem>
        <template v-for="provider in modelCatalog.providers.value" :key="provider.id">
          <MenuItem v-for="entry in provider.models" :key="`${provider.id}:${entry.id}`" :data-testid="`model-option-${provider.id}-${entry.id}`" @select="emit('select-model', { providerID: provider.id, modelID: entry.id }); modelOpen = false">
            {{ provider.name }} · {{ entry.name }}
          </MenuItem>
        </template>
      </MenuRoot>
    </div>

    <MenuRoot :open="commandOpen" @update:open="commandOpen = $event">
      <template #trigger>
        <textarea v-model="model" rows="1" placeholder="Message…" aria-label="Message" :disabled="mutation === 'aborting'" @keydown.esc="commandOpen = false" />
      </template>
      <template v-if="commandOpen">
        <MenuItem v-for="command in commandMatches" :key="command.name" :data-testid="`command-option-${command.name}`" @select="chooseCommand(command.name)">
          <span>/{{ command.name }}</span><small v-if="command.description">{{ command.description }}</small>
        </MenuItem>
      </template>
    </MenuRoot>

    <button v-if="mutation === 'idle'" type="submit" class="composer__send" :disabled="model.trim() === ''">Send</button>
    <button v-else-if="mutation !== 'aborting'" type="button" class="composer__send" @click="emit('abort')">Stop</button>
    <button v-else type="button" class="composer__send" disabled>Stopping…</button>
  </form>
</template>

<style scoped>
.composer { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--sp-2); width: min(860px, calc(100% - var(--sp-6))); margin: 0 auto var(--sp-3); padding: var(--sp-3); border: 1px solid var(--outline-variant); border-radius: var(--r-lg); background: var(--surface); }
.composer__selectors { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: var(--sp-1); }
.composer__selector { min-height: var(--control-height-sm); padding: 0 var(--sp-2); border: 1px solid var(--outline-variant); border-radius: var(--r-full); background: var(--surface); color: var(--on-surface-variant); font: inherit; cursor: pointer; }
.composer :deep([role='menuitem']) span { display: block; }
.composer :deep([role='menuitem']) small { display: block; color: var(--on-surface-variant); }
textarea { box-sizing: border-box; field-sizing: content; width: 100%; min-height: var(--control-height); max-height: min(35vh, 280px); resize: none; border: 0; outline: 0; background: transparent; color: var(--on-surface); font: inherit; line-height: 1.5; }
.composer__send { align-self: end; min-height: var(--control-height); padding: 0 var(--sp-3); border: 0; border-radius: var(--r-md); background: var(--primary); color: var(--on-primary); cursor: pointer; }
.composer__send:disabled { opacity: var(--opacity-disabled); cursor: default; }
</style>
