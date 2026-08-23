import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ChatComposer from './ChatComposer.vue'

const agents = ref([{ name: 'build', description: 'Build agent', mode: 'primary' }])
const commands = ref([{ name: 'review', description: 'Review changes' }])
const providers = ref([{
  id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5', providerID: 'openai' }],
}])
const loadCatalogs = vi.fn().mockResolvedValue(undefined)
const ensureModels = vi.fn().mockResolvedValue(undefined)

vi.mock('../../../composables/useResourceQueries', () => ({
  useCatalogs: () => ({
    agents, commands, loading: ref(false), error: ref(null), loaded: ref(true),
    load: loadCatalogs, refresh: vi.fn(),
  }),
  useModelCatalog: () => ({
    providers, loading: ref(false), error: ref(null), refresh: vi.fn(), ensure: ensureModels,
  }),
}))

describe('ChatComposer', () => {
  beforeEach(() => { loadCatalogs.mockClear(); ensureModels.mockClear() })

  it('selects agent and model through MenuRoot/MenuItem', async () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '', mutation: 'idle', agentName: null, selectedModel: null },
    })

    await wrapper.get('[data-testid="agent-trigger"]').trigger('click')
    await wrapper.get('[data-testid="agent-option-build"]').trigger('click')
    await wrapper.get('[data-testid="model-trigger"]').trigger('click')
    await wrapper.get('[data-testid="model-option-openai-gpt-5"]').trigger('click')

    expect(wrapper.emitted('select-agent')?.at(-1)).toEqual(['build'])
    expect(wrapper.emitted('select-model')?.at(-1)).toEqual([{ providerID: 'openai', modelID: 'gpt-5' }])
    expect(loadCatalogs).toHaveBeenCalledTimes(1)
    expect(ensureModels).toHaveBeenCalledTimes(1)
  })

  it('shows slash command completion and inserts the selected command', async () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '/', mutation: 'idle', agentName: null, selectedModel: null },
    })

    await wrapper.get('[data-testid="command-option-review"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['/review '])
  })
})
