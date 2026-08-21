/**
 * ExpandCard 组件测试（UX Batch D T5：#9 删除独立展开按钮）：
 *  - 整卡可点触发展开（原独立按钮已删除）；
 *  - 成功/失败重试/413 终态/能力门降级/404 /full 回退；
 *  - 在途竞态（ref 变化丢弃旧响应）；
 *  - T5-C2 源码契约：折叠态 max-width:min(100%,500px)、展开态 width:100%；
 *  - T5-C1：源码零旧展开按钮文案；加载中文案保留。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ExpandCard from './ExpandCard.vue'

const { getExpand, getMessageFull, snapshotMode } = vi.hoisted(() => ({
  getExpand: vi.fn(),
  getMessageFull: vi.fn(),
  snapshotMode: vi.fn(),
}))
vi.mock('../api/endpoints', () => ({ getExpand, getMessageFull, snapshotMode }))
vi.mock('../api/errorCopy', () => ({ errorCopy: () => '网络错误，请重试。' }))

/** F-008 能力门开启的 v4 协商快照（["3"].expand 探测合法 + ["4"] 无矛盾）。 */
function modeV4(): unknown {
  return {
    selectedWireVersion: 4,
    versions: {
      current: 4,
      available: [3, 4],
      capabilities: {
        '3': { expand: { categories: ['part_text', 'part_reasoning'], fragmentMaxBytes: 65_536 } },
        '4': { globalSessions: true },
      },
    },
  }
}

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

/** T5：整卡可点——点击根节点触发展开。 */
async function clickCard(wrapper: ReturnType<typeof mount>) {
  await wrapper.get('[data-testid="expand-card"]').trigger('click')
}

describe('ExpandCard', () => {
  beforeEach(() => {
    getExpand.mockReset()
    getMessageFull.mockReset()
    snapshotMode.mockReset().mockReturnValue(modeV4() as never)
  })

  it('流式中显示不可点击 skeleton', async () => {
    const wrapper = card(true)
    expect(wrapper.get('[data-testid="expand-skeleton"]').text()).toContain('生成中')
    await clickCard(wrapper)
    expect(getExpand).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('折叠态整卡可点展开并 emit 结果', async () => {
    const result = { data: { text: '完整历史内容' } }
    getExpand.mockResolvedValue(result)
    const wrapper = card()
    expect(wrapper.get('[data-testid="expand-card"]').attributes('data-state')).toBe('idle')
    await clickCard(wrapper)
    await flushPromises()
    expect(getExpand).toHaveBeenCalledWith('ses-1', 'part_text', 'msg-1', 'part-1', {
      directory: '/work',
    })
    expect(wrapper.get('[data-testid="expand-result-text"]').text()).toBe('完整历史内容')
    expect(wrapper.emitted('expanded')?.[0]).toEqual([result])
    wrapper.unmount()
  })

  it('在途加载中文案保留', async () => {
    let resolve!: (value: unknown) => void
    getExpand.mockReturnValue(new Promise((r) => { resolve = r }))
    const wrapper = card()
    await clickCard(wrapper)
    expect(wrapper.get('[data-testid="expand-card"]').attributes('data-state')).toBe('loading')
    expect(wrapper.get('[data-testid="expand-card"]').text()).toContain('加载中')
    resolve({ data: { text: 'done' } })
    await flushPromises()
    wrapper.unmount()
  })

  it('失败后可重试', async () => {
    getExpand.mockRejectedValueOnce(new Error('nope')).mockResolvedValueOnce({ data: { text: 'retry ok' } })
    const wrapper = card()
    await clickCard(wrapper)
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-error"]').text()).toContain('网络错误')
    await wrapper.get('[data-testid="expand-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-result-text"]').text()).toBe('retry ok')
    wrapper.unmount()
  })

  it('413 进入 exhausted 终态且不再请求', async () => {
    getExpand.mockRejectedValueOnce(Object.assign(new Error('too large'), {
      code: 'expand_fragment_too_large',
    }))
    const wrapper = card()
    await clickCard(wrapper)
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-exhausted"]').text()).toContain('超过')
    expect(wrapper.get('[data-testid="expand-card"]').attributes('data-state')).toBe('exhausted')
    expect(getExpand).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('双击只发起一个请求', async () => {
    let resolve!: (value: unknown) => void
    getExpand.mockReturnValue(new Promise((r) => { resolve = r }))
    const wrapper = card()
    await clickCard(wrapper)
    await clickCard(wrapper)
    expect(getExpand).toHaveBeenCalledTimes(1)
    resolve({ data: { text: '一次' } })
    await flushPromises()
    wrapper.unmount()
  })

  it('流式中的 failed 状态也锁定 retry', async () => {
    getExpand.mockRejectedValueOnce(new Error('nope'))
    const wrapper = card()
    await clickCard(wrapper)
    await flushPromises()
    await wrapper.setProps({ streaming: true })
    expect(wrapper.find('[data-testid="expand-retry"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="expand-skeleton"]').exists()).toBe(true)
    expect(getExpand).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('ref 变化时丢弃在途旧响应并回到 idle', async () => {
    let resolve!: (value: unknown) => void
    getExpand.mockReturnValue(new Promise((r) => { resolve = r }))
    const wrapper = card()
    await clickCard(wrapper)
    await wrapper.setProps({ expandRef: { ...expandRef, href: '/expand/new' } })
    resolve({ data: { text: '旧内容' } })
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-card"]').attributes('data-state')).toBe('idle')
    expect(wrapper.emitted('expanded')).toBeUndefined()
    wrapper.unmount()
  })

  it('ref 变化后迟到 reject 不进入 failed，也不显示旧错误', async () => {
    getExpand.mockRejectedValueOnce({ message: '旧请求失败' })
    const wrapper = card()
    void clickCard(wrapper)
    void wrapper.setProps({ expandRef: { ...expandRef, href: '/expand/new' } })
    await nextTick()
    await nextTick()
    expect(wrapper.find('[data-testid="expand-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="expand-card"]').attributes('data-state')).toBe('idle')
    expect(wrapper.emitted('expanded')).toBeUndefined()
    wrapper.unmount()
  })

  it('受控在途竞态：ref 变化后 reject 才结算——新卡片保持可展开 idle（终判 MINOR-2）', async () => {
    // deferred：ref 变化发生在请求**在途**期间，reject 在其之后才到达
    let rejectOld!: (reason: unknown) => void
    getExpand.mockImplementationOnce(() => new Promise((_resolve, reject) => (rejectOld = reject)))
    const wrapper = card()
    void clickCard(wrapper)
    await nextTick()
    expect(wrapper.get('[data-testid="expand-card"]').attributes('data-state')).toBe('loading') // 已进入在途
    // 在途期间 ref 变化（watch 清理本地状态）
    await wrapper.setProps({ expandRef: { ...expandRef, href: '/expand/new' } })
    await nextTick()
    // 旧请求此时才 reject——不得把新 ref 卡片置为 failed
    rejectOld(new Error('旧请求失败'))
    await flushPromises()
    expect(wrapper.find('[data-testid="expand-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="expand-card"]').attributes('data-state')).toBe('idle')
    expect(wrapper.emitted('expanded')).toBeUndefined()
    // 新 ref 仍可正常发起（旧失败不污染）
    getExpand.mockResolvedValueOnce({ data: { text: '新内容' } })
    await clickCard(wrapper)
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-result-text"]').text()).toBe('新内容')
    wrapper.unmount()
  })

  it('F-008 能力门不可用（snapshotMode=null）→ 不发请求，确定性降级无重试', async () => {
    snapshotMode.mockReturnValue(null)
    const wrapper = card()
    await clickCard(wrapper)
    await flushPromises()
    expect(getExpand).not.toHaveBeenCalled()
    expect(getMessageFull).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="expand-unavailable"]').text()).toContain('未开放内容展开能力')
    expect(wrapper.find('[data-testid="expand-retry"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('F-008 404 thin_route_not_found → /full 回退提取 part 文本', async () => {
    getExpand.mockRejectedValueOnce(Object.assign(new Error('route'), { code: 'thin_route_not_found' }))
    getMessageFull.mockResolvedValueOnce({
      info: {},
      parts: [{ id: 'part-1', text: '从 /full 提取的完整文本' }],
    })
    const wrapper = card()
    await clickCard(wrapper)
    await flushPromises()
    expect(getMessageFull).toHaveBeenCalledWith('ses-1', 'msg-1', '/work')
    expect(wrapper.get('[data-testid="expand-result-text"]').text()).toBe('从 /full 提取的完整文本')
    wrapper.unmount()
  })

  it('F-008 /full 回退提取不到文本 → 确定性降级（不 failed、无重试）', async () => {
    getExpand.mockRejectedValueOnce(Object.assign(new Error('route'), { code: 'thin_route_not_found' }))
    getMessageFull.mockResolvedValueOnce({ info: {}, parts: [{ id: 'part-1' }] })
    const wrapper = card()
    await clickCard(wrapper)
    await flushPromises()
    expect(wrapper.get('[data-testid="expand-unavailable"]').text()).toContain('暂不支持')
    expect(wrapper.find('[data-testid="expand-retry"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

/* =========================================================================
 * T5-C1/C2：源码契约——零旧展开按钮文案；折叠/展开宽度约束。
 * ======================================================================= */
describe('ExpandCard T5 源码契约', () => {
  async function readSource(): Promise<string> {
    // @ts-expect-error - node:fs needed for source contract in src test (src tsconfig excludes node types but vitest provides it at runtime)
    const fs = await import('fs')
    return fs.readFileSync('src/components/ExpandCard.vue', 'utf-8') as string
  }

  it('T5-C1：源码零旧展开按钮文案，无 expand-action 按钮', async () => {
    const source = await readSource()
    // 拼接构造避免本测试文件自身成为 rg 扫描命中点。
    const bannedCopy = ['展开', '完整内容'].join('')
    expect(source).not.toContain(bannedCopy)
    expect(source).not.toContain('expand-action')
  })

  it('T5-C2：折叠态 max-width:min(100%,500px)，展开态 width:100%', async () => {
    const source = await readSource()
    expect(source).toMatch(/\.expand-card\s*\{[^}]*max-width:\s*min\(100%,\s*500px\)/)
    expect(source).toMatch(/\[data-state=['"]expanded['"]\]\s*\{[^}]*width:\s*100%/)
  })
})
