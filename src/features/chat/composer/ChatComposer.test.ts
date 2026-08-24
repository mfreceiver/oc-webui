import { mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-ignore - source-contract checks run in Vitest's Node environment.
import { readFileSync } from 'node:fs'
import ChatComposer from './ChatComposer.vue'
import ConfirmDialog from '../../../ui/overlays/ConfirmDialog.vue'
import { CHAT_SESSION_CONTROLLER } from '../controllers/useChatSessionController'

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
    expect(modelItem.find('small').exists()).toBe(false) // 会话回退项也纯名称（无 provider 副行）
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
    expect(wrapper.get('[data-testid="agent-option-build"]').text()).toContain('build')
  })

  it('agent/model 菜单项为纯名称，无描述副行（small）', async () => {
    const wrapper = mount(ChatComposer, {
      props: { modelValue: '', mutation: 'idle', agentName: null, selectedModel: null },
    })

    await wrapper.get('[data-testid="agent-trigger"]').trigger('click')
    const agentItem = wrapper.get('[data-testid="agent-option-build"]')
    expect(agentItem.text()).toContain('build')
    expect(agentItem.text()).not.toContain('Build agent') // agent description 副行已删
    expect(agentItem.find('small').exists()).toBe(false)

    await wrapper.get('[data-testid="model-trigger"]').trigger('click')
    const modelItem = wrapper.get('[data-testid="model-option-openai-gpt-5"]')
    expect(modelItem.text()).toContain('GPT-5')
    expect(modelItem.text()).not.toContain('OpenAI') // model provider 副行已删（分组头除外）
    expect(modelItem.find('small').exists()).toBe(false)
  })

  it('sizes the popover anchor on narrow viewports so selector labels truncate instead of collapsing', () => {
    // 390px 取证：composer__meta 的 flex 项是 PopoverRoot 锚 span（非按钮），
    // 按钮的 max-width 百分比落在内容尺寸的锚上把 label 挤成 0px。
    // 宽窄控制必须上移到锚（等分半行 + min-width:0），按钮填满锚。
    const media = chatComposerSource.match(/@media \(max-width: 560px\)\s*\{([\s\S]*)\}\s*<\/style>/)?.[1] ?? ''
    expect(media).not.toBe('')
    expect(media).toMatch(/:deep\(\.popover-root__anchor\)\s*\{[^}]*flex:\s*1 1 auto;/s)
    expect(media).toMatch(/:deep\(\.popover-root__anchor\)\s*\{[^}]*min-width:\s*0;/s)
    expect(media).toMatch(/:deep\(\.popover-root__anchor\)\s*\{[^}]*max-width:\s*calc\(50% - var\(--sp-1\)\);/s)
    expect(media).toMatch(/\.composer__selector\s*\{[^}]*width:\s*100%;/s)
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

describe('ChatComposer 子代理计数 / busy 指示 / 强制中止', () => {
  function mountWithSession(session: Record<string, unknown> | null, props: Record<string, unknown> = {}) {
    return mount(ChatComposer, {
      props: { modelValue: '', mutation: 'idle', agentName: null, selectedModel: null, ...props },
      global: session === null ? {} : { provide: { [CHAT_SESSION_CONTROLLER]: session } },
    })
  }

  it('busyChildCount>0 显示「N 个子任务运行中」pill，归零后隐藏', async () => {
    const session = { selfBusy: ref(false), busyChildCount: ref(2) }
    const wrapper = mountWithSession(session)
    const pill = wrapper.get('[data-testid="subagents-pill"]')
    expect(pill.attributes('role')).toBe('status')
    expect(pill.text()).toBe('2 个子任务运行中')
    session.busyChildCount.value = 0
    await nextTick()
    expect(wrapper.find('[data-testid="subagents-pill"]').exists()).toBe(false)
  })

  it('selfBusy：显示运行中指示、占位符切换、composer--busy，且仍可发送（下一 turn 排队消费）', async () => {
    const session = { selfBusy: ref(true), busyChildCount: ref(0) }
    const wrapper = mountWithSession(session)
    expect(wrapper.get('.composer__activity').text()).toBe('运行中')
    expect(wrapper.get('.composer__textarea').attributes('placeholder')).toBe('正在生成…')
    expect(wrapper.classes()).toContain('composer--busy')
    // busy 不再拦截发送：发送钮照常可用，停止钮在上方 live 行
    expect(wrapper.find('[data-testid="composer-send"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-stop"]').exists()).toBe(true)
    await wrapper.get('.composer__textarea').setValue('hi')
    await wrapper.get('.composer__textarea').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit')).toHaveLength(1)
    // 发送钮可点（非 disabled），form submit 同样提交
    expect((wrapper.get('[data-testid="composer-send"]').element as HTMLButtonElement).disabled).toBe(false)
    await wrapper.find('form').trigger('submit')
    expect(wrapper.emitted('submit')).toHaveLength(2)
  })

  it('停止钮迁移：位于输入框上方 live 行（activity 旁小钮），输入框 actions 区仅剩发送钮', () => {
    const session = { selfBusy: ref(true), busyChildCount: ref(0) }
    const wrapper = mountWithSession(session)
    // 停止钮在 live 行内，不在输入框 actions 区
    expect(wrapper.find('.composer__live [data-testid="composer-stop"]').exists()).toBe(true)
    expect(wrapper.find('.composer__actions [data-testid="composer-stop"]').exists()).toBe(false)
    // actions 区只有一个按钮，且是发送
    const actionButtons = wrapper.findAll('.composer__actions button')
    expect(actionButtons).toHaveLength(1)
    expect(actionButtons[0]!.attributes('data-testid')).toBe('composer-send')
    // 小钮形态（源码契约）：独立的 .composer__stop 小按钮样式，旧的大号 --stop 变体已清理
    expect(chatComposerSource).toContain('.composer__stop')
    expect(chatComposerSource).not.toContain('composer__action--stop')
  })

  it('发送钮可见性：sending/selfBusy 下可见（可续发），仅 aborting 隐藏（live 行显示停止指示）', () => {
    const sending = mountWithSession(null, { mutation: 'sending' })
    expect(sending.find('[data-testid="composer-send"]').exists()).toBe(true)
    const aborting = mountWithSession(null, { mutation: 'aborting' })
    expect(aborting.find('[data-testid="composer-send"]').exists()).toBe(false)
    expect(aborting.find('[data-testid="composer-stop"]').exists()).toBe(false)
    // aborting：live 行内显示旋转停止指示替代停止钮
    expect(aborting.find('.composer__live .composer__stopping-indicator').exists()).toBe(true)
    expect(aborting.get('.composer__activity').text()).toBe('正在停止')
  })

  it('强制中止：停止钮 → danger 确认弹窗 → confirm 后 emit abort', async () => {
    const session = { selfBusy: ref(true), busyChildCount: ref(2) }
    const wrapper = mountWithSession(session)
    const dialog = () => wrapper.findComponent(ConfirmDialog)
    expect(dialog().props('open')).toBe(false)
    await wrapper.get('[data-testid="composer-stop"]').trigger('click')
    expect(dialog().props('open')).toBe(true)
    expect(dialog().props('danger')).toBe(true)
    expect(wrapper.get('[data-testid="confirm-dialog-body"]').text()).toContain('将中止当前会话及运行中的子任务')
    await wrapper.get('[data-testid="confirm-dialog-confirm"]').trigger('click')
    expect(wrapper.emitted('abort')).toHaveLength(1)
    expect(dialog().props('open')).toBe(false)
  })

  it('取消确认不 emit abort', async () => {
    const session = { selfBusy: ref(true), busyChildCount: ref(0) }
    const wrapper = mountWithSession(session)
    await wrapper.get('[data-testid="composer-stop"]').trigger('click')
    await wrapper.get('[data-testid="confirm-dialog-cancel"]').trigger('click')
    expect(wrapper.emitted('abort')).toBeUndefined()
    expect(wrapper.findComponent(ConfirmDialog).props('open')).toBe(false)
  })

  it('idle root + busy children：发送钮照常，停止钮在 live 行（强制中止可达）', () => {
    const session = { selfBusy: ref(false), busyChildCount: ref(2) }
    const wrapper = mountWithSession(session)
    expect(wrapper.find('[data-testid="composer-send"]').exists()).toBe(true)
    expect(wrapper.find('.composer__live [data-testid="composer-stop"]').exists()).toBe(true)
    expect(wrapper.find('.composer__activity').exists()).toBe(false)
  })

  it('sending 态停止钮同样经确认后 emit abort', async () => {
    const wrapper = mountWithSession(null, { mutation: 'sending' })
    await wrapper.get('[data-testid="composer-stop"]').trigger('click')
    await wrapper.get('[data-testid="confirm-dialog-confirm"]').trigger('click')
    expect(wrapper.emitted('abort')).toHaveLength(1)
  })

  it('未注入 controller：无 pill/停止钮，send 正常（回归兼容）', async () => {
    const wrapper = mountWithSession(null)
    expect(wrapper.find('[data-testid="subagents-pill"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-stop"]').exists()).toBe(false)
    await wrapper.get('.composer__textarea').setValue('hi')
    await wrapper.get('.composer__textarea').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit')).toHaveLength(1)
  })
})
