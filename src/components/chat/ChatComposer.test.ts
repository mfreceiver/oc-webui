/**
 * ChatComposer 组件测试（自 MessageInput.test.ts + AgentCommandPicker.test.ts
 * 行为迁移，P4）：
 *  - 受控草稿（F6：发送不清空）/ canSend 门 / Ctrl(Meta)+Enter 发送（isComposing 守卫）；
 *  - disabled / streaming 状态与占位文本；
 *  - Stop → StopConfirmDialog 确认 abort；abortError 直发重试；
 *  - Agent 弹出层：hidden !== true 过滤 / 默认项 emit null / 选择透传 /
 *    sessionId 变化关层（原 AgentCommandPicker 三测试合并迁入）。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ChatComposer from './ChatComposer.vue'
import type { AgentEntry } from '../../composables/useCatalogs'

function agent(name: string, hidden = false): AgentEntry {
  return { name, hidden } as AgentEntry
}

function mountComposer(props: Record<string, unknown> = {}) {
  return mount(ChatComposer, {
    props: { modelValue: '', ...props },
  })
}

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

  it('Ctrl+Enter 发送当前草稿；发送后不清空（F6）', async () => {
    const wrapper = mountComposer({ modelValue: '实现折叠条' })
    await flushPromises()
    await wrapper
      .get('[data-testid="message-input-text"]')
      .trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(wrapper.emitted('send')).toEqual([['实现折叠条']])
    // F6：发送不自清空——父级所有权决定。
    expect(wrapper.props('modelValue')).toBe('实现折叠条')
    wrapper.unmount()
  })

  it('Meta+Enter 发送；裸 Enter 不发送；IME 组字中（isComposing）不发送', async () => {
    const wrapper = mountComposer({ modelValue: '文本' })
    await flushPromises()
    const ta = wrapper.get('[data-testid="message-input-text"]')
    await ta.trigger('keydown', { key: 'Enter', metaKey: true })
    expect(wrapper.emitted('send')).toEqual([['文本']])
    await ta.trigger('keydown', { key: 'Enter' })
    await ta.trigger('keydown', { key: 'Enter', shiftKey: true })
    await ta.trigger('keydown', { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(wrapper.emitted('send')).toHaveLength(1)
    wrapper.unmount()
  })

  it('空白输入禁用发送；disabled / streaming 门住发送与按钮', async () => {
    const blank = mountComposer({ modelValue: '   ' })
    await flushPromises()
    expect(blank.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
    await blank.get('[data-testid="message-input-send"]').trigger('click')
    expect(blank.emitted('send')).toBeUndefined()
    blank.unmount()

    const disabled = mountComposer({ modelValue: '文本', disabled: true })
    await flushPromises()
    const ta = disabled.get('[data-testid="message-input-text"]')
    expect(ta.attributes('disabled')).toBeDefined()
    await ta.trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(disabled.emitted('send')).toBeUndefined()
    expect(ta.attributes('placeholder')).toBe('会话数据加载中…')
    disabled.unmount()

    const streaming = mountComposer({ modelValue: '文本', streaming: true })
    await flushPromises()
    // streaming：隐藏发送、显示 Stop。
    expect(streaming.find('[data-testid="message-input-send"]').exists()).toBe(false)
    expect(streaming.find('[data-testid="message-input-abort"]').exists()).toBe(true)
    expect(streaming.get('[data-testid="message-input-text"]').attributes('placeholder')).toBe(
      '生成中…可继续输入，发送将排队',
    )
    streaming.unmount()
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
  it('弹出层过滤 hidden !== true；「默认（不指定）」emit null；选择透传 agent 名', async () => {
    const wrapper = mountComposer({
      agents: [agent('build'), agent('plan'), agent('secret', true)],
    })
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-option-build"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-option-plan"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-option-secret"]').exists()).toBe(false)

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
})
