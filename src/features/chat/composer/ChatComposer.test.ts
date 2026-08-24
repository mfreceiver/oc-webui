import { mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-ignore - source-contract checks run in Vitest's Node environment.
import { readFileSync } from 'node:fs'
import ChatComposer from './ChatComposer.vue'

const chatComposerSource = readFileSync('src/features/chat/composer/ChatComposer.vue', 'utf8')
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
  beforeEach(() => {
    loadCatalogs.mockClear()
    ensureModels.mockClear()
    agents.value = [{ name: 'build', description: 'Build agent', mode: 'primary' }]
    commands.value = [{ name: 'review', description: 'Review changes' }]
    providers.value = [{
      id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5', providerID: 'openai' }],
    }]
  })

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

  it('uses Model consistently for the default model selector', async () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '', mutation: 'idle', agentName: null, selectedModel: null },
    })

    expect(wrapper.get('[data-testid="model-trigger"]').text()).toContain('Model')
    await wrapper.get('[data-testid="model-trigger"]').trigger('click')
    expect(wrapper.get('[data-testid="model-option-default"]').text()).toContain('默认 Model')
  })

  it('submits only on a plain Enter key', async () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: 'Ship it', mutation: 'idle', agentName: null, selectedModel: null },
    })
    const textarea = wrapper.get('textarea')

    await textarea.trigger('keydown', { key: 'Enter', shiftKey: true })
    await textarea.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await textarea.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(wrapper.emitted('submit')).toBeUndefined()

    await textarea.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit')).toEqual([[]])
  })

  it('keeps command completion outside the single input surface', () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '/', mutation: 'idle', agentName: null, selectedModel: null },
    })
    const zone = wrapper.get('.composer__input-zone')
    const inputShell = zone.get('.composer__input-shell')

    expect(inputShell.get('textarea').classes()).toContain('composer__textarea')
    expect(inputShell.find('.popover-root__anchor').exists()).toBe(false)
    expect(zone.get('.composer__command-menu').get('[data-testid="command-option-review"]').element.textContent).toContain('review')
  })

  it('hides default agent/model items when session has an agent/model and catalogs are empty', async () => {
    agents.value = []
    providers.value = []
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '', mutation: 'idle', agentName: 'build', selectedModel: { providerID: 'openai', modelID: 'gpt-5' } },
    })

    await wrapper.get('[data-testid="agent-trigger"]').trigger('click')
    expect(wrapper.find('[data-testid="agent-option-default"]').exists()).toBe(false)
    const agentItem = wrapper.get('[data-testid="agent-option-build"]')
    expect(agentItem.text()).toContain('build')

    await wrapper.get('[data-testid="model-trigger"]').trigger('click')
    expect(wrapper.find('[data-testid="model-option-default"]').exists()).toBe(false)
    const modelItem = wrapper.get('[data-testid="model-option-openai-gpt-5"]')
    expect(modelItem.text()).toContain('gpt-5')
    expect(modelItem.text()).toContain('openai')
  })

  it('shows default agent/model items when session has no agent/model (empty/new session)', async () => {
    agents.value = []
    providers.value = []
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '', mutation: 'idle', agentName: null, selectedModel: null },
    })

    await wrapper.get('[data-testid="agent-trigger"]').trigger('click')
    expect(wrapper.get('[data-testid="agent-option-default"]').text()).toContain('默认 Agent')

    await wrapper.get('[data-testid="model-trigger"]').trigger('click')
    expect(wrapper.get('[data-testid="model-option-default"]').text()).toContain('默认 Model')
  })

  it('shows catalog agent items with checkmark when session agent is in catalog', async () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '', mutation: 'idle', agentName: 'build', selectedModel: null },
    })

    await wrapper.get('[data-testid="agent-trigger"]').trigger('click')
    expect(wrapper.find('[data-testid="agent-option-default"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="agent-option-build"]').text()).toContain('Build agent')
  })

  it('inserts the highlighted command on Enter instead of submitting', async () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '/', mutation: 'idle', agentName: null, selectedModel: null },
    })
    const textarea = wrapper.get('textarea')

    await textarea.trigger('keydown', { key: 'Enter' })

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['/review '])
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(wrapper.find('.composer__command-menu').exists()).toBe(false)
  })

  it('cycles command highlight with ArrowUp/ArrowDown and Enter picks the highlighted one', async () => {
    commands.value = [
      { name: 'review', description: 'Review changes' },
      { name: 'revert', description: 'Revert message' },
    ]
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '/r', mutation: 'idle', agentName: null, selectedModel: null },
    })
    const textarea = wrapper.get('textarea')
    const review = wrapper.get('[data-testid="command-option-review"]')
    const revert = wrapper.get('[data-testid="command-option-revert"]')

    expect(review.attributes('aria-selected')).toBe('true')
    expect(review.attributes('role')).toBe('option')
    expect(wrapper.get('.composer__command-menu').attributes('role')).toBe('listbox')
    expect(textarea.attributes('aria-activedescendant')).toBe('command-option-review')

    await textarea.trigger('keydown', { key: 'ArrowDown' })
    expect(revert.attributes('aria-selected')).toBe('true')

    await textarea.trigger('keydown', { key: 'ArrowDown' })
    expect(review.attributes('aria-selected')).toBe('true')

    await textarea.trigger('keydown', { key: 'ArrowUp' })
    expect(revert.attributes('aria-selected')).toBe('true')

    await textarea.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['/revert '])
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  it('closes the command menu on Escape without touching the draft', async () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '/rev', mutation: 'idle', agentName: null, selectedModel: null },
    })
    const textarea = wrapper.get('textarea')

    await textarea.trigger('keydown', { key: 'Escape' })

    expect(wrapper.find('.composer__command-menu').exists()).toBe(false)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('closes the command menu on outside pointerdown but not from menu or textarea', async () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '/', mutation: 'idle', agentName: null, selectedModel: null },
      attachTo: document.body,
    })
    try {
      const menu = wrapper.get('.composer__command-menu')

      menu.element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      await nextTick()
      expect(wrapper.find('.composer__command-menu').exists()).toBe(true)

      wrapper.get('textarea').element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      await nextTick()
      expect(wrapper.find('.composer__command-menu').exists()).toBe(true)

      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      await nextTick()
      expect(wrapper.find('.composer__command-menu').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('centers the action column vertically beside a multi-line textarea', () => {
    expect(chatComposerSource).toMatch(/\.composer__actions\s*\{[^}]*align-self:\s*center;/s)
    expect(chatComposerSource).not.toMatch(/\.composer__actions\s*\{[^}]*align-self:\s*end;/s)
  })
})
