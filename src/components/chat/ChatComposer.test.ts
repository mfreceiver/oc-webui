/**
 * ChatComposer 组件测试（自 MessageInput.test.ts + AgentCommandPicker.test.ts
 * 行为迁移，P4）：
 *  - 受控草稿（F6：发送不清空）/ canSend 门 / 裸 Enter 发送（isComposing 守卫）；
 *  - disabled / streaming 状态与占位文本；
 *  - Stop → StopConfirmDialog 确认 abort；abortError 直发重试；
 *  - Agent 弹出层：hidden !== true 过滤 / 默认项 emit null / 选择透传 /
 *    sessionId 变化关层（原 AgentCommandPicker 三测试合并迁入）。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ChatComposer from './ChatComposer.vue'
import type { AgentEntry } from '../../composables/useCatalogs'
import type { ProviderEntry } from '../../api/protocol'

function agent(name: string, hidden = false): AgentEntry {
  return { name, hidden } as AgentEntry
}

function mountComposer(props: Record<string, unknown> = {}) {
  return mount(ChatComposer, {
    props: { modelValue: '', ...props },
    attachTo: document.body,
  })
}

const PROVIDERS: ProviderEntry[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    models: [
      { id: 'gpt-5', name: 'GPT-5', limit: { context: 200_000 } },
      { id: 'gpt-mini', name: 'GPT Mini', limit: { context: 100_000 } },
    ],
  },
]

describe('ChatComposer：受控输入与发送（MessageInput 迁移）', () => {
  it('受控组件：textarea 绑定 modelValue，输入回传 update:modelValue', async () => {
    const wrapper = mountComposer({ modelValue: '草稿A' })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    expect((ta.element as HTMLTextAreaElement).value).toBe('草稿A')
    await ta.setValue('新草稿')
    expect(wrapper.emitted('update:modelValue')).toEqual([['新草稿']])
    wrapper.unmount()
  })

  it('⑧ 空闲裸 Enter 发送当前草稿；发送后不清空（F6）', async () => {
    const wrapper = mountComposer({ modelValue: '实现折叠条' })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['实现折叠条']])
    // F6：发送不自清空——父级所有权决定。
    expect(wrapper.props('modelValue')).toBe('实现折叠条')
    wrapper.unmount()
  })

  it('⑧ Shift+Enter 换行不发送；Ctrl/Meta+Enter 不再是发送键（纯忽略）；IME 组字中（isComposing）不发送', async () => {
    const wrapper = mountComposer({ modelValue: '文本' })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    // Shift+Enter：换行（默认行为），不发送。
    await ta.trigger('keydown', { key: 'Enter', shiftKey: true })
    // Ctrl/Meta+Enter：非发送键——不拦截也不发送（需求⑧：发送键就是 Enter）。
    await ta.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await ta.trigger('keydown', { key: 'Enter', metaKey: true })
    // IME 组字中：确认候选的 Enter 不发送。
    await ta.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(wrapper.emitted('send')).toBeUndefined()
    wrapper.unmount()
  })

  it('⑧ streaming 态裸 Enter = 排队发送（emit send 不被门控；占位文案提示排队）', async () => {
    const wrapper = mountComposer({ modelValue: '排队消息', streaming: true })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    expect(ta.attributes('placeholder')).toBe('生成中…Enter 发送将排队')
    await ta.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['排队消息']])
    wrapper.unmount()
  })

  it('⑧ 空白草稿裸 Enter 不发送（canSend 门：trim 后为空）', async () => {
    const wrapper = mountComposer({ modelValue: '   \n  ' })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toBeUndefined()
    wrapper.unmount()
  })

  it('空白输入禁用发送；disabled 门住发送与按钮；streaming 期 Send 可排队', async () => {
    const blank = mountComposer({ modelValue: '   ' })
    await flushPromises()
    expect(blank.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
    await blank.get('[data-testid="message-input-send"]').trigger('click')
    expect(blank.emitted('send')).toBeUndefined()
    blank.unmount()

    const disabled = mountComposer({ modelValue: '文本', disabled: true })
    await flushPromises()
    const ta = disabled.get('[data-testid="message-input-text"]')
    // 焦点稳定性：输入框不因 authority 在途而禁用（disabled 会强制丢焦，见
    // 专项用例）；门控改由 canSend/Send 按钮承担。
    expect(ta.attributes('disabled')).toBeUndefined()
    expect(disabled.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
    // disabled 态裸 Enter 也不发送（canSend 门）。
    await ta.trigger('keydown', { key: 'Enter' })
    expect(disabled.emitted('send')).toBeUndefined()
    expect(ta.attributes('placeholder')).toBe('会话数据加载中…')
    disabled.unmount()

    const streaming = mountComposer({ modelValue: '文本', streaming: true })
    await flushPromises()
    // streaming：Stop 与 Send 并存，Send 非 disabled（排队发送语义）。
    expect(streaming.find('[data-testid="message-input-send"]').exists()).toBe(true)
    expect(streaming.find('[data-testid="message-input-abort"]').exists()).toBe(true)
    expect(streaming.get('[data-testid="message-input-send"]').attributes('disabled')).toBeUndefined()
    expect(streaming.get('[data-testid="message-input-text"]').attributes('placeholder')).toBe(
      '生成中…Enter 发送将排队',
    )
    streaming.unmount()
  })

  it('streaming 期裸 Enter 触发 send（排队）；Shift+Enter 不触发', async () => {
    const wrapper = mountComposer({ modelValue: '排队消息', streaming: true })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    await ta.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['排队消息']])
    await ta.trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(wrapper.emitted('send')).toHaveLength(1)
    wrapper.unmount()
  })

  it('Stop 需确认：打开 StopConfirmDialog，确认后 emit abort', async () => {
    const wrapper = mountComposer({ streaming: true })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await flushPromises()
    const dialog = wrapper.findComponent({ name: 'StopConfirmDialog' })
    expect(dialog.exists()).toBe(true)
    expect(wrapper.emitted('abort')).toBeUndefined()
    dialog.vm.$emit('confirm')
    await flushPromises()
    expect(wrapper.emitted('abort')).toHaveLength(1)
    wrapper.unmount()
  })

  it('abortError 存在时跳过确认直接 emit abort（重试语义）', async () => {
    const wrapper = mountComposer({ streaming: true, abortError: '中止失败：网络错误' })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('abort')).toHaveLength(1)
    // 对话框常驻挂载、:open 控制——abortError 直发时保持关闭。
    expect(wrapper.findComponent({ name: 'StopConfirmDialog' }).props('open')).toBe(false)
    wrapper.unmount()
  })
})

describe('ChatComposer：Agent 弹出层（AgentCommandPicker 迁移）', () => {
  it('面板信任数据层过滤结果；「默认（不指定）」emit null；选择透传 agent 名', async () => {
    const wrapper = mountComposer({
      agents: [agent('build'), agent('plan'), agent('secret', true)],
    })
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-option-build"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-option-plan"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-option-secret"]').exists()).toBe(true)

    await wrapper.get('[data-testid="composer-agent-default"]').trigger('click')
    expect(wrapper.emitted('selectAgent')).toEqual([[null]])

    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-option-build"]').trigger('click')
    expect(wrapper.emitted('selectAgent')).toEqual([[null], ['build']])
    // 选择后弹出层关闭。
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('label 显示当前 agent；空 catalog 空态；sessionId 变化关闭弹出层', async () => {
    const wrapper = mountComposer({ agentName: 'plan', agents: [] })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toBe('plan')

    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('无可用 agent')

    await wrapper.setProps({ sessionId: 'sess-new' })
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('agent 键盘协议：方向键导航、Enter 选择、Escape 关闭并还焦、Tab 离开关闭', async () => {
    const wrapper = mountComposer({ agents: [agent('build'), agent('plan')] })
    await flushPromises()
    const trigger = wrapper.get('[data-testid="composer-agent-btn"]')
    expect(trigger.attributes('aria-haspopup')).toBe('listbox')
    expect(trigger.attributes('aria-controls')).toBeTruthy()

    await trigger.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(true)
    expect((document.activeElement as HTMLElement)?.dataset.testid).toBe('composer-agent-default')

    await wrapper.get('[data-testid="composer-agent-default"]').trigger('keydown', { key: 'ArrowDown' })
    expect((document.activeElement as HTMLElement)?.dataset.testid).toBe('composer-agent-option-build')
    await wrapper.get('[data-testid="composer-agent-option-build"]').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('selectAgent')).toEqual([['build']])

    await trigger.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-default"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger.element)

    await trigger.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-default"]').trigger('keydown', { key: 'Tab' })
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('ChatComposer：模型选择器', () => {
  it('渲染 provider/model，默认项清空；模型项显示选中态并 emit 精确 ID', async () => {
    const wrapper = mountComposer({
      providers: PROVIDERS,
      selectedModel: { providerID: 'openai', modelID: 'gpt-5' },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('openai/gpt-5')
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="composer-model-provider-openai"]').text()).toBe('OpenAI')
    const selected = wrapper.get('[data-testid="composer-model-option-openai-gpt-5"]')
    expect(selected.attributes('role')).toBe('option')
    expect(selected.attributes('aria-selected')).toBe('true')
    expect(selected.find('svg').exists()).toBe(true)

    await wrapper.get('[data-testid="composer-model-option-openai-gpt-mini"]').trigger('click')
    expect(wrapper.emitted('selectModel')).toEqual([[{ providerID: 'openai', modelID: 'gpt-mini' }]])

    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-model-default"]').trigger('click')
    expect(wrapper.emitted('selectModel')).toEqual([
      [{ providerID: 'openai', modelID: 'gpt-mini' }],
      [null],
    ])
    wrapper.unmount()
  })

  it('两 chip 共用单开状态；模型方向键+Space 选择；外点关闭', async () => {
    const wrapper = mountComposer({ agents: [agent('build')], providers: PROVIDERS })
    await flushPromises()

    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(true)
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-model-panel"]').exists()).toBe(true)

    await wrapper.get('[data-testid="composer-model-default"]').trigger('keydown', { key: 'ArrowDown' })
    expect((document.activeElement as HTMLElement)?.dataset.testid).toBe('composer-model-option-openai-gpt-5')
    await wrapper.get('[data-testid="composer-model-option-openai-gpt-5"]').trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('selectModel')).toEqual([[{ providerID: 'openai', modelID: 'gpt-5' }]])

    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-picker-overlay"]').trigger('click')
    expect(wrapper.find('[data-testid="composer-model-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('ChatComposer：处理中状态条与 chip 文案（UI 修复）', () => {
  it('模型 chip 无「模型：」前缀：默认态只显示「默认」，选中态只显示 provider/model', async () => {
    const wrapper = mountComposer({ providers: PROVIDERS })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toBe('默认')
    await wrapper.setProps({ selectedModel: { providerID: 'openai', modelID: 'gpt-5' } })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toBe('openai/gpt-5')
    wrapper.unmount()
  })

  it('running 时 chips 居左、「运行中」RunningPill 居右同行；空闲不渲染（不占行）', async () => {
    const idle = mountComposer({ providers: PROVIDERS })
    await flushPromises()
    expect(idle.find('[data-testid="running-pill"]').exists()).toBe(false)
    idle.unmount()

    const busy = mountComposer({ providers: PROVIDERS, running: true })
    await flushPromises()
    const row = busy.get('.composer__pickers')
    const pill = busy.get('[data-testid="running-pill"]')
    // 与 agent/model chips 同行：chips 为行内首子节点（左），RunningPill 为
    // 末子节点（右），位于 .composer__pickers 内。
    expect(pill.element.closest('.composer__pickers')).not.toBeNull()
    expect(row.element.firstElementChild?.classList.contains('composer__chips')).toBe(true)
    expect(busy.find('.composer__pickers .composer__chips').exists()).toBe(true)
    expect(pill.element.previousElementSibling?.classList.contains('composer__chips')).toBe(true)
    expect(pill.element.nextElementSibling).toBeNull()
    busy.unmount()
  })

  it('disabled（authority 刷新在途）不锁输入框：textarea 无 disabled 属性、可聚焦可编辑', async () => {
    const wrapper = mountComposer({ providers: PROVIDERS, disabled: true })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    // 焦点稳定性回归锚点：持有焦点的元素变 disabled 会被浏览器强制丢焦到
    // body（jsdom 不模拟，真实环境即「新消息到达焦点被抢」的根因）——输入框
    // 必须永远不因 authority 在途而禁用。
    expect(ta.attributes('disabled')).toBeUndefined()
    // 对照：authority 门控仍生效于 chips 与发送（禁输入不禁发送以外的交互）。
    expect(wrapper.get('[data-testid="composer-agent-btn"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
    // 可聚焦 + 可编辑（草稿本地状态不受刷新影响）。
    ;(ta.element as HTMLTextAreaElement).focus()
    expect(document.activeElement).toBe(ta.element)
    await ta.setValue('刷新期间继续输入')
    expect(wrapper.emitted('update:modelValue')).toEqual([['刷新期间继续输入']])
    wrapper.unmount()
  })
})
