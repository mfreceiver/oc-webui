import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ExpandCard from './ExpandCard.vue'

const { getExpand } = vi.hoisted(() => ({ getExpand: vi.fn() }))
vi.mock('../api/endpoints', () => ({ getExpand }))
vi.mock('../api/errorCopy', () => ({ errorCopy: () => '网络错误，请重试。' }))

const expandRef = {
  category: 'part_text',
  messageID: 'msg-1',
  partID: 'part-1',
  href: '/expand/msg-1/part-1',
} as const

function card(streaming = false) {
  return mount(ExpandCard, {
    props: { sessionId: 'ses-1', directory: '/work', expandRef, streaming },
  })
}

describe('ExpandCard', () => {
  beforeEach(() => getExpand.mockReset())

  it('流式中显示不可点击 skeleton', () => {
    const wrapper = card(true)
    expect(wrapper.get('[data-testid="expand-skeleton"]').text()).toContain('生成中')
    expect(wrapper.find('[data-testid="expand-action"]').exists()).toBe(false)
  })

  it('成功展开并 emit 结果', async () => {
    const result = { data: { text: '完整历史内容' } }
    getExpand.mockResolvedValue(result)
    const wrapper = card()
    void wrapper.get('[data-testid="expand-action"]').trigger('click')
    await nextTick()
    await flushPromises()
    expect(getExpand).toHaveBeenCalledWith('ses-1', 'part_text', 'msg-1', 'part-1', {
      directory: '/work',
      mode: undefined,
      wireVersion: 3,
    })
    expect(wrapper.get('[data-testid="expand-result-text"]').text()).toBe('完整历史内容')
    expect(wrapper.emitted('expanded')?.[0]).toEqual([result])
  })

  it('失败后可重试', async () => {
    getExpand.mockRejectedValueOnce(new Error('nope')).mockResolvedValueOnce({ data: { text: 'retry ok' } })
    const wrapper = card()
    await wrapper.get('[data-testid="expand-action"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-error"]').text()).toContain('网络错误')
    await wrapper.get('[data-testid="expand-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-result-text"]').text()).toBe('retry ok')
  })

  it('413 进入 exhausted 终态且不再请求', async () => {
    getExpand.mockRejectedValueOnce(Object.assign(new Error('too large'), {
      code: 'expand_fragment_too_large',
    }))
    const wrapper = card()
    await wrapper.get('[data-testid="expand-action"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-exhausted"]').text()).toContain('超过')
    expect(wrapper.find('[data-testid="expand-action"]').exists()).toBe(false)
    expect(getExpand).toHaveBeenCalledTimes(1)
  })

  it('双击只发起一个请求', async () => {
    let resolve!: (value: unknown) => void
    getExpand.mockReturnValue(new Promise((r) => { resolve = r }))
    const wrapper = card()
    await wrapper.get('[data-testid="expand-action"]').trigger('click')
    await wrapper.get('[data-testid="expand-action"]').trigger('click')
    expect(getExpand).toHaveBeenCalledTimes(1)
    resolve({ data: { text: '一次' } })
    await flushPromises()
  })

  it('流式中的 failed 状态也锁定 retry', async () => {
    getExpand.mockRejectedValueOnce(new Error('nope'))
    const wrapper = card()
    await wrapper.get('[data-testid="expand-action"]').trigger('click')
    await flushPromises()
    await wrapper.setProps({ streaming: true })
    expect(wrapper.find('[data-testid="expand-retry"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="expand-skeleton"]').exists()).toBe(true)
    expect(getExpand).toHaveBeenCalledTimes(1)
  })

  it('ref 变化时丢弃在途旧响应并回到 idle', async () => {
    let resolve!: (value: unknown) => void
    getExpand.mockReturnValue(new Promise((r) => { resolve = r }))
    const wrapper = card()
    await wrapper.get('[data-testid="expand-action"]').trigger('click')
    await wrapper.setProps({ expandRef: { ...expandRef, href: '/expand/new' } })
    resolve({ data: { text: '旧内容' } })
    await flushPromises()
    expect(wrapper.find('[data-testid="expand-action"]').exists()).toBe(true)
    expect(wrapper.emitted('expanded')).toBeUndefined()
  })

  it('ref 变化后迟到 reject 不进入 failed，也不显示旧错误', async () => {
    getExpand.mockRejectedValueOnce({ message: '旧请求失败' })
    const wrapper = card()
    void wrapper.get('[data-testid="expand-action"]').trigger('click')
    void wrapper.setProps({ expandRef: { ...expandRef, href: '/expand/new' } })
    await nextTick()
    await nextTick()
    expect(wrapper.find('[data-testid="expand-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="expand-action"]').exists()).toBe(true)
    expect(wrapper.emitted('expanded')).toBeUndefined()
  })

  it('受控在途竞态：ref 变化后 reject 才结算——新卡片保持可展开 idle（终判 MINOR-2）', async () => {
    // deferred：ref 变化发生在请求**在途**期间，reject 在其之后才到达
    let rejectOld!: (reason: unknown) => void
    getExpand.mockImplementationOnce(() => new Promise((_resolve, reject) => (rejectOld = reject)))
    const wrapper = card()
    void wrapper.get('[data-testid="expand-action"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="expand-card"]').attributes('data-state')).toBe('loading') // 已进入在途
    // 在途期间 ref 变化（watch 清理本地状态）
    await wrapper.setProps({ expandRef: { ...expandRef, href: '/expand/new' } })
    await nextTick()
    // 旧请求此时才 reject——不得把新 ref 卡片置为 failed
    rejectOld(new Error('旧请求失败'))
    await flushPromises()
    expect(wrapper.find('[data-testid="expand-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="expand-action"]').exists()).toBe(true)
    expect(wrapper.emitted('expanded')).toBeUndefined()
    // 新 ref 仍可正常发起（旧失败不污染）
    getExpand.mockResolvedValueOnce({ data: { text: '新内容' } })
    await wrapper.get('[data-testid="expand-action"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-result-text"]').text()).toBe('新内容')
    wrapper.unmount()
  })

})
