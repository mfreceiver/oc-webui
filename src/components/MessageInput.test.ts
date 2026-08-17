/**
 * MessageInput 单测（F6 rev-3 受控语义）：update:modelValue / send / Enter /
 * Shift+Enter / disabled / abort emit。发送不再自清空——所有权在父级。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import MessageInput from './MessageInput.vue'

afterEach(() => {
  vi.restoreAllMocks()
  // rev-5 NOTE-1：fake timers 用例（3s 确认回退）显式恢复，防跨用例泄漏。
  vi.useRealTimers()
})

function inputOf(wrapper: ReturnType<typeof mount>) {
  return wrapper.get('[data-testid="message-input-text"]')
}

function valueOf(wrapper: ReturnType<typeof mount>): string {
  return (inputOf(wrapper).element as HTMLTextAreaElement).value
}

describe('MessageInput（受控）', () => {
  it('受控值：textarea 显示 modelValue；输入 → update:modelValue 上抛', async () => {
    const wrapper = mount(MessageInput, { props: { modelValue: '草稿' } })
    expect(valueOf(wrapper)).toBe('草稿')
    await inputOf(wrapper).setValue('新草稿')
    expect(wrapper.emitted('update:modelValue')).toEqual([['新草稿']])
  })

  it('点击发送：emit send(当前 modelValue)，不清空（F6 所有权在父级）', async () => {
    const wrapper = mount(MessageInput, { props: { modelValue: '你好' } })
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(wrapper.emitted('send')).toEqual([['你好']])
    expect(valueOf(wrapper)).toBe('你好') // 不自清空——父级决定清空/恢复
  })

  it('Enter 换行；Ctrl/Meta+Enter 发送；Shift+Enter 换行；IME composing 不发送', async () => {
    const wrapper = mount(MessageInput, { props: { modelValue: '第一行' } })
    await inputOf(wrapper).trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toBeUndefined()

    await wrapper.setProps({ modelValue: '第二行' })
    await inputOf(wrapper).trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(wrapper.emitted('send')).toBeUndefined() // Shift+Enter 保留换行

    await inputOf(wrapper).trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(wrapper.emitted('send')).toEqual([['第二行']])

    await wrapper.setProps({ modelValue: '第三行' })
    await inputOf(wrapper).trigger('keydown', { key: 'Enter', metaKey: true })
    expect(wrapper.emitted('send')).toEqual([['第二行'], ['第三行']])

    await wrapper.setProps({ modelValue: '输入法中' })
    await inputOf(wrapper).trigger('keydown', { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(wrapper.emitted('send')).toEqual([['第二行'], ['第三行']])
  })

  it('空白 modelValue：发送按钮 disabled、Enter 不 emit', async () => {
    const wrapper = mount(MessageInput, { props: { modelValue: '   ' } })
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
    await inputOf(wrapper).trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('disabled：textarea 与按钮均禁用', async () => {
    const wrapper = mount(MessageInput, { props: { disabled: true, modelValue: '文本' } })
    expect(inputOf(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
  })

  it('streaming：显示停止按钮，首击确认、二击 emit abort', async () => {
    const wrapper = mount(MessageInput, { props: { streaming: true, modelValue: '文本' } })
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(false)
    const abort = wrapper.get('[data-testid="message-input-abort"]')
    await abort.trigger('click')
    expect(abort.text()).toContain('确认停止？')
    expect(wrapper.emitted('abort')).toBeUndefined()
    await abort.trigger('click')
    expect(wrapper.emitted('abort')).toHaveLength(1)
  })

  it('停止确认 3 秒后回退；aborting 显示停止中且禁用', async () => {
    vi.useFakeTimers()
    const wrapper = mount(MessageInput, { props: { streaming: true, modelValue: '文本' } })
    const abort = wrapper.get('[data-testid="message-input-abort"]')
    await abort.trigger('click')
    expect(abort.text()).toContain('确认停止？')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(abort.text()).toContain('停止')
    expect(abort.text()).not.toContain('确认停止？')

    await wrapper.setProps({ aborting: true })
    expect(abort.text()).toContain('停止中…')
    expect(abort.attributes('disabled')).toBeDefined()
  })

  it('streaming 结束、abortError、session 切换和卸载均清除停止确认', async () => {
    vi.useFakeTimers()
    const wrapper = mount(MessageInput, { props: { streaming: true, sessionId: 's1', modelValue: '文本' } })
    const abort = wrapper.get('[data-testid="message-input-abort"]')

    await abort.trigger('click')
    await wrapper.setProps({ streaming: false })
    await wrapper.setProps({ streaming: true })
    expect(abort.text()).toContain('停止')

    await abort.trigger('click')
    await wrapper.setProps({ abortError: '中止失败' })
    expect(abort.text()).toContain('停止')

    await wrapper.setProps({ abortError: undefined })
    await abort.trigger('click')
    await wrapper.setProps({ sessionId: 's2' })
    expect(abort.text()).toContain('停止')

    await abort.trigger('click')
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(wrapper.emitted('abort')).toBeUndefined()
  })

  it('abortError 存在时首击直接 emit abort', async () => {
    const wrapper = mount(MessageInput, {
      props: { streaming: true, abortError: '中止失败', modelValue: '文本' },
    })
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    expect(wrapper.emitted('abort')).toHaveLength(1)
  })
})

describe('MessageInput M3：agent 徽章（受控展示）', () => {
  it('agentName 非空：输入框上方显示 chip；点击 → emit clear-agent', async () => {
    const wrapper = mount(MessageInput, { props: { modelValue: '文本', agentName: 'build' } })
    const chip = wrapper.get('[data-testid="message-input-agent-chip"]')
    expect(chip.text()).toContain('build')
    expect(chip.attributes('title')).toContain('build')
    await chip.trigger('click')
    expect(wrapper.emitted('clear-agent')).toHaveLength(1)
    // 受控：不清除本地态——chip 显隐由父级 agentName 决定。
    expect(wrapper.get('[data-testid="message-input-agent-chip"]').text()).toContain('build')
  })

  it('agentName 缺省/null：不渲染 chip', () => {
    const none = mount(MessageInput, { props: { modelValue: '文本' } })
    expect(none.find('[data-testid="message-input-agent-chip"]').exists()).toBe(false)
    const nulled = mount(MessageInput, { props: { modelValue: '文本', agentName: null } })
    expect(nulled.find('[data-testid="message-input-agent-chip"]').exists()).toBe(false)
  })

  it('agentName 清空后 chip 消失（父级受控驱动）', async () => {
    const wrapper = mount(MessageInput, { props: { modelValue: '文本', agentName: 'build' } })
    await wrapper.setProps({ agentName: null })
    expect(wrapper.find('[data-testid="message-input-agent-chip"]').exists()).toBe(false)
  })
})
