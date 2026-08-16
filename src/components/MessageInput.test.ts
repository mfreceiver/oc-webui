/**
 * MessageInput 单测：发送/清空/Enter/Shift+Enter/disabled/abort emit。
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

describe('MessageInput', () => {
  it('点击发送：emit send(文本) 并清空 textarea', async () => {
    const wrapper = mount(MessageInput)
    await inputOf(wrapper).setValue('你好')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(wrapper.emitted('send')).toEqual([['你好']])
    expect((inputOf(wrapper).element as HTMLTextAreaElement).value).toBe('')
  })

  it('Enter 发送；Shift+Enter 换行不发送', async () => {
    const wrapper = mount(MessageInput)
    await inputOf(wrapper).setValue('第一行')
    await inputOf(wrapper).trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toHaveLength(1)

    await inputOf(wrapper).setValue('第二行')
    await inputOf(wrapper).trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(wrapper.emitted('send')).toHaveLength(1) // Shift+Enter 不发送
    expect(wrapper.emitted('send')).toEqual([['第一行']]) // 无新增 emit
    // 裸 Enter 后文本仍为「第二行」→ 可发送
    await inputOf(wrapper).trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['第一行'], ['第二行']])
  })

  it('空白输入：发送按钮 disabled、Enter 不 emit', async () => {
    const wrapper = mount(MessageInput)
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
    await inputOf(wrapper).setValue('   ')
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
    await inputOf(wrapper).trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('disabled：textarea 与按钮均禁用', async () => {
    const wrapper = mount(MessageInput, { props: { disabled: true } })
    expect(inputOf(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeDefined()
  })

  it('streaming：显示 abort 按钮（emit abort）、隐藏发送', async () => {
    const wrapper = mount(MessageInput, { props: { streaming: true } })
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(false)
    const abort = wrapper.get('[data-testid="message-input-abort"]')
    await abort.trigger('click')
    expect(wrapper.emitted('abort')).toHaveLength(1)
  })
})
