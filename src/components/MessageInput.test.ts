/**
 * MessageInput 单测（F6 rev-3 受控语义）：update:modelValue / send / Enter /
 * Shift+Enter / disabled / abort emit。发送不再自清空——所有权在父级。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import MessageInput from './MessageInput.vue'

afterEach(() => {
  vi.restoreAllMocks()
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

  it('Enter 发送；Shift+Enter 换行不发送', async () => {
    const wrapper = mount(MessageInput, { props: { modelValue: '第一行' } })
    await inputOf(wrapper).trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['第一行']])

    await wrapper.setProps({ modelValue: '第二行' })
    await inputOf(wrapper).trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(wrapper.emitted('send')).toEqual([['第一行']]) // Shift+Enter 不发送
    // 裸 Enter 后发送当前受控值
    await inputOf(wrapper).trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['第一行'], ['第二行']])
  })

  it('空白 modelValue：发送按钮 disabled、Enter 不 emit', async () => {
    const wrapper = mount(MessageInput, { props: { modelValue: '   ' } })
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
    await inputOf(wrapper).trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('disabled：textarea 与按钮均禁用', async () => {
    const wrapper = mount(MessageInput, { props: { disabled: true, modelValue: '文本' } })
    expect(inputOf(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
  })

  it('streaming：显示 abort 按钮（emit abort）、隐藏发送', async () => {
    const wrapper = mount(MessageInput, { props: { streaming: true, modelValue: '文本' } })
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(false)
    const abort = wrapper.get('[data-testid="message-input-abort"]')
    await abort.trigger('click')
    expect(wrapper.emitted('abort')).toHaveLength(1)
  })
})
