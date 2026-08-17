import { flushPromises, mount } from '@vue/test-utils'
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
    await wrapper.get('[data-testid="expand-action"]').trigger('click')
    await flushPromises()
    expect(getExpand).toHaveBeenCalledWith('ses-1', 'part_text', 'msg-1', 'part-1', { directory: '/work', mode: undefined })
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

})
