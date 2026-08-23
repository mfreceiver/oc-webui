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
import { nextTick } from 'vue'
import ChatComposer from './ChatComposer.vue'
import composerSource from './ChatComposer.vue?raw'
import StopConfirmDialog from './StopConfirmDialog.vue'
import type { AgentEntry, CommandEntry } from '../../composables/useResourceQueries'
import type { ProviderEntry } from '../../api/protocol'
import { accentForeground, darken, directoryColor } from '../../composables/useDirectoryColor'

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

  it('中止在途时阻止发送，结束后恢复发送', async () => {
    const wrapper = mountComposer({ modelValue: '等待发送', aborting: true })
    await flushPromises()
    const textarea = wrapper.get('[data-testid="message-input-text"]')
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
    await textarea.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toBeUndefined()

    await wrapper.setProps({ aborting: false })
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeUndefined()
    await textarea.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['等待发送']])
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

    // agentName 为 null → 默认项可见
    expect(wrapper.find('[data-testid="composer-agent-default"]').exists()).toBe(true)
    await wrapper.get('[data-testid="composer-agent-default"]').trigger('click')
    expect(wrapper.emitted('selectAgent')).toEqual([[null]])

    // 选中 agent → 默认项不再可见
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-option-build"]').trigger('click')
    expect(wrapper.emitted('selectAgent')).toEqual([[null], ['build']])
    // 选择后弹出层关闭。
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(false)

    // 模拟父级更新 agentName prop（emit 后父级同步选中态）
    await wrapper.setProps({ agentName: 'build' })
    // 重新打开 → 默认项不存在（agentName 有值）
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-default"]').exists()).toBe(false)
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

    // 模拟父级更新 agentName
    await wrapper.setProps({ agentName: 'build' })

    await trigger.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-default"]').exists()).toBe(false)
    // 选中后无默认项，Escape 关闭面板并还焦
    await wrapper.get('[data-testid="composer-agent-option-build"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger.element)

    await trigger.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-option-build"]').trigger('keydown', { key: 'Tab' })
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('ChatComposer：模型选择器', () => {
  it('渲染 provider/model，默认项只在 null 时展示；模型项显示选中态并 emit 精确 ID', async () => {
    const wrapper = mountComposer({
      providers: PROVIDERS,
      selectedModel: { providerID: 'openai', modelID: 'gpt-5' },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('openai/gpt-5')
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()

    // selectedModel 有值 → 默认项不存在
    expect(wrapper.find('[data-testid="composer-model-default"]').exists()).toBe(false)

    expect(wrapper.get('[data-testid="composer-model-provider-openai"]').text()).toBe('OpenAI')
    const selected = wrapper.get('[data-testid="composer-model-option-openai-gpt-5"]')
    expect(selected.attributes('role')).toBe('option')
    expect(selected.attributes('aria-selected')).toBe('true')
    expect(selected.find('svg').exists()).toBe(true)

    await wrapper.get('[data-testid="composer-model-option-openai-gpt-mini"]').trigger('click')
    expect(wrapper.emitted('selectModel')).toEqual([[{ providerID: 'openai', modelID: 'gpt-mini' }]])
    wrapper.unmount()
  })

  it('模型默认项：selectedModel 为 null 时可见；选中后重新打开不再显示', async () => {
    const wrapper = mountComposer({ providers: PROVIDERS })
    await flushPromises()
    // 初始 null → 默认项可见
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-model-default"]').exists()).toBe(true)

    // 选中一个模型
    await wrapper.get('[data-testid="composer-model-option-openai-gpt-5"]').trigger('click')
    expect(wrapper.emitted('selectModel')).toEqual([[{ providerID: 'openai', modelID: 'gpt-5' }]])

    // 模拟父级更新 selectedModel
    await wrapper.setProps({ selectedModel: { providerID: 'openai', modelID: 'gpt-5' } })
    // 重新打开 → 默认项不再存在
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-model-default"]').exists()).toBe(false)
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

    // 初始 null → 默认项存在，方向键从默认项移到第一模型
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
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toBe('Model')
    await wrapper.setProps({ selectedModel: { providerID: 'openai', modelID: 'gpt-5' } })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toBe('openai/gpt-5')
    wrapper.unmount()
  })

  it('子代理 pill 仅 busyChildCount>0 显示；RunningPill 已移除，停止按钮独立成组居右', async () => {
    const idle = mountComposer({ providers: PROVIDERS })
    await flushPromises()
    // 用户 m00590：RunningPill（Busy 计时）整体移除——不再渲染。
    expect(idle.find('[data-testid="running-pill"]').exists()).toBe(false)
    expect(idle.find('.composer__running').exists()).toBe(false)
    expect(idle.find('[data-testid="subagents-pill"]').exists()).toBe(false)
    idle.unmount()

    const busy = mountComposer({ providers: PROVIDERS, running: true, busyChildCount: 3 })
    await flushPromises()
    const row = busy.get('.composer__pickers')
    expect(busy.find('[data-testid="running-pill"]').exists()).toBe(false)
    const subagents = busy.get('[data-testid="subagents-pill"]')
    const stop = busy.get('[data-testid="running-pill-abort"]')
    expect(row.element.firstElementChild?.classList.contains('composer__chips')).toBe(true)
    expect(busy.find('.composer__pickers .composer__chips').exists()).toBe(true)
    const group = stop.element.closest('.composer__running')
    expect(group).not.toBeNull()
    expect(subagents.text()).toBe('Subagent 3')
    expect(subagents.element.previousElementSibling?.classList.contains('composer__chips')).toBe(true)
    expect(subagents.element.nextElementSibling).toBe(group)
    expect(row.element.lastElementChild).toBe(group)
    expect(stop.element.nextElementSibling).toBeNull()
    busy.unmount()
  })

  it('目录存在时注入项目 hash 色，并由输入焦点和发送按钮消费（无目录保留 token 回退）', async () => {
    const directory = '/p/x'
    const colored = mountComposer({ directory, modelValue: '发送内容' })
    await flushPromises()
    expect(colored.get('[data-testid="message-input"]').attributes('style')).toContain(
      `--composer-accent: ${directoryColor(directory)}`,
    )
    colored.unmount()

    const plain = mountComposer()
    await flushPromises()
    expect(plain.get('[data-testid="message-input"]').attributes('style')).toBeUndefined()
    plain.unmount()

    expect(composerSource).toMatch(
      /\.composer__row:focus-within\s*\{[\s\S]*?box-shadow:\s*0 0 0 2px var\(--composer-accent, var\(--focus-ring-color\)\)/,
    )
    expect(composerSource).toMatch(
      /\.composer__btn--send\s*\{[\s\S]*?background:\s*var\(--composer-accent, var\(--composer-accent-default\)\)/,
    )
    expect(composerSource).toMatch(
      /\.composer__btn--send:not\(:disabled\):hover\s*\{[\s\S]*?var\(--composer-accent, var\(--composer-accent-default\)\)/,
    )
    expect(composerSource).toMatch(
      /\.composer__btn--send:not\(:disabled\):hover\s*\{[\s\S]*?color:\s*var\(--composer-on-accent-hover/,
    )
    expect(composerSource).toMatch(
      /\.composer__btn--send\s*\{[\s\S]*?color:\s*var\(--composer-on-accent\)/,
    )
    expect(composerSource).toMatch(
      /\.composer__btn--send\s+svg\s*\{[\s\S]*?transform:\s*rotate\(-45deg\)/,
    )
  })

  it('B1 P0 发送钮白色前景四场景：焦点环 fallback 链保持 + 仅注入 accent + 无目录回退', async () => {
    const directory = '/p/x'
    const accent = directoryColor(directory)

    // 场景① 无目录焦点环：fallback 链字面量必须保持原样（零语义变化）
    expect(composerSource).toMatch(
      /\.composer__row:focus-within\s*\{[\s\S]*?box-shadow:\s*0 0 0 2px var\(--composer-accent, var\(--focus-ring-color\)\)/,
    )

    // 场景② 有目录焦点环：inline --composer-accent 注入（现有行为回归）；
    // 审计⑤：同时注入 hover/active 的 WCAG 择优前景 --composer-on-accent-hover
    const colored = mountComposer({ directory, modelValue: '发送内容' })
    await flushPromises()
    const coloredStyle = colored.get('[data-testid="message-input"]').attributes('style') ?? ''
    expect(coloredStyle).toContain('--composer-accent:')
    expect(coloredStyle).toContain('--composer-on-accent-hover:')

    // 场景④ 有目录发送钮：禁止**裸** on-accent 注入（hover 变体允许）；
    // hover 前景值 = accentForeground(darken(accent, 0.85))。
    expect(coloredStyle).not.toMatch(/(?:^|;)\s*--composer-on-accent\s*:/)
    expect(coloredStyle).toContain(`--composer-on-accent-hover: ${accentForeground(darken(accent, 0.85))}`)
    colored.unmount()

    // 场景③ 无目录发送钮：无 inline 注入，bg 回退 var(--composer-accent-default)
    // （oracle 裁决 2：深色默认发送钮呈深蓝；浅色 token 值即 var(--primary) 不变），
    // 块级 fg var(--composer-on-accent)（恒白本体不动）
    const plain = mountComposer({ modelValue: '发送内容' })
    await flushPromises()
    expect(plain.get('[data-testid="message-input"]').attributes('style')).toBeUndefined()
    plain.unmount()
    expect(composerSource).toMatch(
      /\.composer__btn--send\s*\{[\s\S]*?background:\s*var\(--composer-accent, var\(--composer-accent-default\)\);\s*\n\s*color:\s*var\(--composer-on-accent\)/,
    )
  })

  it('运行状态条右侧停止按钮复用同一确认链，确认前不 emit abort', async () => {
    const wrapper = mountComposer({ providers: PROVIDERS, running: true, streaming: true })
    await flushPromises()
    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('abort')).toBeUndefined()
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()
    expect(wrapper.emitted('abort')).toHaveLength(1)
    wrapper.unmount()
  })

  it('服务端 busy 但尚未进入 token 流时，运行中止按钮仍可点击', async () => {
    const wrapper = mountComposer({ providers: PROVIDERS, running: true, streaming: false })
    await flushPromises()

    const stop = wrapper.get('[data-testid="running-pill-abort"]')
    expect(stop.attributes('disabled')).toBeUndefined()

    await stop.trigger('click')
    await flushPromises()
    expect(wrapper.findComponent({ name: 'StopConfirmDialog' }).exists()).toBe(true)
    expect(wrapper.emitted('abort')).toBeUndefined()

    wrapper.unmount()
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

describe('StopConfirmDialog：焦点圈闭与还焦（批次 A3 §四.1b）', () => {
  /** 查找 Teleport 到 body 的 dialog 内的按钮。 */
  function dialogButton(testId: string): HTMLButtonElement | null {
    return document.body.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
  }

  it('打开时聚焦取消按钮（首个安全操作）', async () => {
    const wrapper = mountComposer({ streaming: true })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await flushPromises()
    // Teleport 渲染到 body，不能从 wrapper 内查找
    expect(document.body.querySelector('[data-testid="stop-confirm"]')).not.toBeNull()
    // nextTick 后取消按钮应获得焦点
    await flushPromises()
    expect(document.activeElement?.getAttribute('data-testid')).toBe('stop-confirm-cancel')
    wrapper.unmount()
  })

  it('Tab 前向圈闭：取消 → 确认 → 取消', async () => {
    const wrapper = mountComposer({ streaming: true })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await flushPromises()

    const cancel = dialogButton('stop-confirm-cancel')!
    const confirm = dialogButton('stop-confirm-ok')!
    expect(cancel).not.toBeNull()
    expect(confirm).not.toBeNull()

    // 触发 Tab 键事件（bubbles 以达 window 监听器）
    cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(document.activeElement).toBe(confirm)

    confirm.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(document.activeElement).toBe(cancel)

    wrapper.unmount()
  })

  it('Shift+Tab 反向圈闭：确认 → 取消 → 确认', async () => {
    const wrapper = mountComposer({ streaming: true })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await flushPromises()

    const cancel = dialogButton('stop-confirm-cancel')!
    const confirm = dialogButton('stop-confirm-ok')!
    confirm.focus()
    await flushPromises()

    confirm.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    await flushPromises()
    expect(document.activeElement).toBe(cancel)

    cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    await flushPromises()
    expect(document.activeElement).toBe(confirm)

    wrapper.unmount()
  })

  it('Escape 关闭对话框', async () => {
    const wrapper = mountComposer({ streaming: true })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[data-testid="stop-confirm"]')).not.toBeNull()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('[data-testid="stop-confirm"]')).toBeNull()

    wrapper.unmount()
  })

  it('取消按钮关闭并还焦至 Stop 按钮', async () => {
    const wrapper = mountComposer({ streaming: true })
    await flushPromises()
    const stopBtn = wrapper.get('[data-testid="message-input-abort"]')
    // happy-dom 不自动聚焦 click 目标，显式聚焦以让 previousFocus 正确捕获
    ;(stopBtn.element as HTMLButtonElement).focus()
    await stopBtn.trigger('click')
    await flushPromises()

    const cancel = dialogButton('stop-confirm-cancel')!
    cancel.click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="stop-confirm"]')).toBeNull()
    expect(document.activeElement).toBe(stopBtn.element)

    wrapper.unmount()
  })

  it('确认按钮关闭并还焦至 Stop 按钮', async () => {
    const wrapper = mountComposer({ streaming: true })
    await flushPromises()
    const stopBtn = wrapper.get('[data-testid="message-input-abort"]')
    ;(stopBtn.element as HTMLButtonElement).focus()
    await stopBtn.trigger('click')
    await flushPromises()

    const confirm = dialogButton('stop-confirm-ok')!
    confirm.click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="stop-confirm"]')).toBeNull()
    expect(document.activeElement).toBe(stopBtn.element)

    wrapper.unmount()
  })

  it('确认按钮禁用时（aborting）Tab 圈闭仅取消（单控件循环）', async () => {
    const wrapper = mount(StopConfirmDialog, {
      props: { open: true, aborting: true },
      attachTo: document.body,
    })
    await flushPromises()

    const cancel = dialogButton('stop-confirm-cancel')!
    const confirm = dialogButton('stop-confirm-ok')!
    expect(cancel).not.toBeNull()
    expect(confirm).not.toBeNull()
    expect(confirm.disabled).toBe(true)

    // 确认取消按钮可聚焦
    cancel.focus()
    await flushPromises()
    expect(document.activeElement).toBe(cancel)

    // Tab：仅一个可用控件 → 保持焦点在取消
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    // happy-dom 需要直接在元素上派发并手动调用监听器逻辑
    window.dispatchEvent(tabEvent)
    await flushPromises()
    expect(document.activeElement).toBe(cancel)

    // Shift+Tab 同理
    const shiftTabEvent = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    window.dispatchEvent(shiftTabEvent)
    await flushPromises()
    expect(document.activeElement).toBe(cancel)

    wrapper.unmount()
  })
})

/* =========================================================================
 * v4.5.2：/command 自动补全建议面板（对照 ocdroid ComposerStateInputs 匹配算法）
 * ======================================================================= */

const CMDS: CommandEntry[] = [
  { name: 'compact', description: '压缩上下文' },
  { name: 'new', description: '新建会话' },
]

describe('ChatComposer：命令建议面板（v4.5.2）', () => {
  it('输入以 / 开头且无空格 → 显示面板；普通文本不显示', async () => {
    const wrapper = mountComposer({ modelValue: '/c', commands: CMDS })
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="composer-command-item"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="composer-command-item"]').text()).toContain('compact')

    await wrapper.setProps({ modelValue: '普通消息' })
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('裸 / 显示全部命令（前缀过滤 startsWith）', async () => {
    const wrapper = mountComposer({ modelValue: '/', commands: CMDS })
    await flushPromises()
    expect(wrapper.findAll('[data-testid="composer-command-item"]')).toHaveLength(2)
    wrapper.unmount()
  })

  it('完全匹配排除：/compact（已输完整）不再打扰 → 面板隐藏', async () => {
    const wrapper = mountComposer({ modelValue: '/compact', commands: CMDS })
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('输入含空格（已在输参数）→ 面板隐藏', async () => {
    const wrapper = mountComposer({ modelValue: '/compact f', commands: CMDS })
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('点击条目回填 /name + 尾随空格（进入参数输入态，面板自然隐藏）', async () => {
    const wrapper = mountComposer({ modelValue: '/c', commands: CMDS })
    await flushPromises()
    await wrapper.get('[data-testid="composer-command-item"]').trigger('click')
    const emittedValues = wrapper.emitted('update:modelValue')
    expect(emittedValues?.at(-1)).toEqual(['/compact '])
    // 受控回填后（父级更新 modelValue）面板因含空格隐藏。
    await wrapper.setProps({ modelValue: '/compact ' })
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('键盘协议：↑↓ 循环移动高亮；Enter 选中回填（不 emit send）', async () => {
    const wrapper = mountComposer({ modelValue: '/', commands: CMDS })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    const items = () => wrapper.findAll('[data-testid="composer-command-item"]')

    expect(items()[0]!.attributes('aria-selected')).toBe('true')
    await ta.trigger('keydown', { key: 'ArrowDown' })
    expect(items()[1]!.attributes('aria-selected')).toBe('true')
    await ta.trigger('keydown', { key: 'ArrowUp' }) // 循环回绕
    expect(items()[0]!.attributes('aria-selected')).toBe('true')

    await ta.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['/compact '])
    expect(wrapper.emitted('send')).toBeUndefined()
    wrapper.unmount()
  })

  it('Esc 只关面板不清输入；面板关闭期间 Enter 照常发送', async () => {
    const wrapper = mountComposer({ modelValue: '/c', commands: CMDS })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    await ta.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(false)
    // 输入未被清除：Esc 后 Enter 直接发送当前草稿（无面板 → 维持现状）。
    expect((ta.element as HTMLTextAreaElement).value).toBe('/c')
    await ta.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['/c']])
    wrapper.unmount()
  })

  it('无面板时 Enter 照常 emit send（完全匹配 /compact 直接发送）', async () => {
    const wrapper = mountComposer({ modelValue: '/compact', commands: CMDS })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['/compact']])
    wrapper.unmount()
  })

  it('可见条数封顶（8 条）+ 计数提示', async () => {
    const many: CommandEntry[] = Array.from({ length: 10 }, (_, i) => ({ name: `x${i}` }))
    const wrapper = mountComposer({ modelValue: '/x', commands: many })
    await flushPromises()
    expect(wrapper.findAll('[data-testid="composer-command-item"]')).toHaveLength(8)
    const count = wrapper.get('[data-testid="composer-command-count"]')
    expect(count.text()).toContain('10')
    wrapper.unmount()
  })

  it('sessionId 变化关闭面板（对齐 agent picker 行为）', async () => {
    const wrapper = mountComposer({ modelValue: '/c', commands: CMDS, sessionId: 's1' })
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(true)
    await wrapper.setProps({ sessionId: 's2' })
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('commands 缺省（未传入）→ 不显示面板', async () => {
    const wrapper = mountComposer({ modelValue: '/c' })
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(false)
    wrapper.unmount()
  })

  /* ---- rev-sgpt 门控修复回归 ---- */

  it('BLOCKER：高亮索引越界防护——清单缩短后 clamp 到末位，Enter 选中修正项不抛错', async () => {
    const many: CommandEntry[] = Array.from({ length: 10 }, (_, i) => ({ name: `c${i}` }))
    const wrapper = mountComposer({ modelValue: '/c', commands: many })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    const items = () => wrapper.findAll('[data-testid="composer-command-item"]')

    // 10 条匹配（封顶可见 8）→ ↓×7 高亮索引 7。
    for (let i = 0; i < 7; i++) await ta.trigger('keydown', { key: 'ArrowDown' })
    expect(items()[7]!.attributes('aria-selected')).toBe('true')

    // catalog 刷新/落地后同 token 仅剩 1 条 → 索引 clamp 到 0（不越界）。
    await wrapper.setProps({ commands: [{ name: 'c0', description: '唯一' }] })
    await flushPromises()
    expect(items()).toHaveLength(1)
    expect(items()[0]!.attributes('aria-selected')).toBe('true')

    await ta.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['/c0 '])
    expect(wrapper.emitted('send')).toBeUndefined()
    wrapper.unmount()
  })

  it('IME 组合期不拦截不导航：isComposing 的 ArrowDown/Escape 不 preventDefault、高亮不动、面板不关', async () => {
    const wrapper = mountComposer({ modelValue: '/', commands: CMDS })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    const items = () => wrapper.findAll('[data-testid="composer-command-item"]')

    const composingKey = (key: string): KeyboardEvent => {
      const ev = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true })
      Object.defineProperty(ev, 'isComposing', { value: true })
      return ev
    }

    // 组合期 ArrowDown：交给 IME（选候选）——不 preventDefault、不移动高亮。
    const down = composingKey('ArrowDown')
    ta.element.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
    expect(items()[0]!.attributes('aria-selected')).toBe('true')

    // 组合期 Escape：关候选层而非建议面板——不 preventDefault、面板仍开。
    const esc = composingKey('Escape')
    ta.element.dispatchEvent(esc)
    expect(esc.defaultPrevented).toBe(false)
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(true)

    // 对照组：非组合期 ArrowDown 正常拦截导航（preventDefault + 高亮下移；
    // 原生 dispatch 不触发 VTU 的 nextTick 刷新，断言 DOM 前手动 flush）。
    const plainDown = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true, bubbles: true })
    ta.element.dispatchEvent(plainDown)
    expect(plainDown.defaultPrevented).toBe(true)
    await nextTick()
    expect(items()[1]!.attributes('aria-selected')).toBe('true')
    wrapper.unmount()
  })

  it('应修4 互斥：命令建议面板打开时打开 agent picker → 建议面板关闭', async () => {
    const wrapper = mountComposer({ modelValue: '/c', commands: CMDS, agents: [agent('build')] })
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(true)

    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('应修4 互斥：agent picker 打开时命令建议出现 → picker 关闭（反向亦然单开）', async () => {
    const wrapper = mountComposer({ modelValue: '', commands: CMDS, agents: [agent('build')] })
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(true)

    // 输入变为 / 前缀命令态（受控 modelValue 由父级更新）→ 建议层出现 → picker 关。
    await wrapper.setProps({ modelValue: '/c' })
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('ChatComposer：输入框 3 行上限（用户 m00492：textarea 最高 3 行，超出内滚）', () => {
  /** happy-dom scrollHeight 恒 0——按阶段注入可控值。 */
  function setScrollHeight(el: Element, value: number): void {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => value })
  }

  function textareaOf(wrapper: ReturnType<typeof mountComposer>): HTMLTextAreaElement {
    return wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement
  }

  /** autogrow 在 nextTick 回调里改 ref → 渲染 job 排到再下一 tick；双等待收敛。 */
  async function settle(): Promise<void> {
    await nextTick()
    await nextTick()
  }

  it('内容超过 3 行（scrollHeight 180px）→ 高度钳到 84px 上限且内容内滚；无展开 toggle', async () => {
    const wrapper = mountComposer()
    const el = textareaOf(wrapper)
    setScrollHeight(el, 180)
    await wrapper.setProps({ modelValue: '第一行\n第二行\n第三行\n第四行' })
    await settle()
    expect(el.style.height).toBe('84px')
    expect(el.style.overflowY).toBe('auto')
    expect(wrapper.find('[data-testid="composer-height-toggle"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('内容 2 行（60px）→ 自然长高到 60px 不内滚；清空复位 36px 基线', async () => {
    const wrapper = mountComposer()
    const el = textareaOf(wrapper)
    setScrollHeight(el, 60)
    await wrapper.setProps({ modelValue: '两行内容' })
    await settle()
    expect(el.style.height).toBe('60px')
    expect(el.style.overflowY).toBe('hidden')
    setScrollHeight(el, 10)
    await wrapper.setProps({ modelValue: '' })
    await settle()
    expect(el.style.height).toBe('36px')
    wrapper.unmount()
  })

  it('高度上限恒 84px 不随视口变化（旧窄屏 cap 逻辑移除）', async () => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 })
    const wrapper = mountComposer()
    const el = textareaOf(wrapper)
    setScrollHeight(el, 500)
    await wrapper.setProps({ modelValue: '长内容' })
    await settle()
    expect(el.style.height).toBe('84px')
    wrapper.unmount()
  })
})
