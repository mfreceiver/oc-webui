/**
 * DiffTab 组件测试（F-034，2026-08 审计整改批 3）：渲染三态（统计条/空态/
 * 降级态）+ 逐文件 diff 成功/失败分支 + F-008 能力门确定性降级（含
 * thin_route_not_found）。纯展示面，端点经 vi.mock 注入。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import DiffTab from './DiffTab.vue'
import type { MessageSkeleton, SessionSkeleton } from '../../api/protocol'

const { getExpand, snapshotMode } = vi.hoisted(() => ({
  getExpand: vi.fn(),
  snapshotMode: vi.fn(),
}))
vi.mock('../../api/endpoints', () => ({ getExpand, snapshotMode }))

/** F-008 能力门开启的 v4 协商快照。 */
function modeV4(): unknown {
  return {
    selectedWireVersion: 4,
    versions: {
      current: 4,
      available: [3, 4],
      capabilities: {
        '3': { expand: { categories: ['info_summary_diffs'], fragmentMaxBytes: 65_536 } },
        '4': { globalSessions: true },
      },
    },
  }
}

function sessionWith(summary: SessionSkeleton['summary']): SessionSkeleton {
  return { id: 'ses-1', directory: '/work', summary } as SessionSkeleton
}

/** 带 info_summary_diffs expandRef 的消息 fixture。 */
function diffMessage(): MessageSkeleton {
  return {
    id: 'm1',
    info: { expandRefs: [{ category: 'info_summary_diffs', messageID: 'm1' }] },
  } as unknown as MessageSkeleton
}

function tab(overrides: Record<string, unknown> = {}) {
  return mount(DiffTab, {
    props: {
      sessionId: 'ses-1',
      directory: '/work',
      session: null,
      messages: [],
      ...overrides,
    },
  })
}

beforeEach(() => {
  getExpand.mockReset()
  snapshotMode.mockReset().mockReturnValue(modeV4() as never)
})

describe('DiffTab 渲染', () => {
  it('统计条：summary 计数展示（additions/deletions/files）', () => {
    const wrapper = tab({ session: sessionWith({ additions: 12, deletions: 3, files: 2 }) })
    const text = wrapper.get('[data-testid="diff-summary"]').text()
    expect(text).toContain('12')
    expect(text).toContain('3')
    expect(text).toContain('2')
  })

  it('空态：无 summary 且无 diff → 空态文案', () => {
    const wrapper = tab()
    expect(wrapper.get('[data-testid="diff-empty"]').text()).toContain('尚无 diff')
  })

  it('降级：有 summary 但消息无 expandRef → 灰字降级提示', () => {
    const wrapper = tab({ session: sessionWith({ additions: 1, deletions: 0, files: 1 }) })
    expect(wrapper.get('[data-testid="diff-degraded"]').text()).toContain('暂无可展开的逐文件 diff')
  })
})

describe('DiffTab 逐文件 diff（含 F-008 分支）', () => {
  it('成功：getExpand 解析 → 文件行 + 内联 diff 文本', async () => {
    getExpand.mockResolvedValueOnce({
      category: 'info_summary_diffs',
      messageID: 'm1',
      data: {
        diffs: [
          { path: 'src/a.ts', status: 'modified', diff: '@@ -1 +1 @@\n-old\n+new' },
          { file: 'docs/b.md', kind: 'added' },
        ],
      },
    })
    const wrapper = tab({ session: sessionWith({ additions: 1, deletions: 1, files: 2 }), messages: [diffMessage()] })
    await flushPromises()
    expect(getExpand).toHaveBeenCalledWith('ses-1', 'info_summary_diffs', 'm1', undefined, {
      directory: '/work',
    })
    expect(wrapper.find('[data-testid="diff-files"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="diff-file-src/a.ts"]').exists()).toBe(true)
    // 手风琴默认折叠 → 点击展开后可见内联 diff 文本
    await wrapper.get('[data-testid="diff-file-head-src/a.ts"]').trigger('click')
    expect(wrapper.get('[data-testid="diff-text"]').text()).toContain('+new')
    // 第二条（docs/b.md）保持折叠，无内联文本；展开后走「无 diff 文本」分支
    await wrapper.get('[data-testid="diff-file-head-docs/b.md"]').trigger('click')
    expect(wrapper.find('[data-testid="diff-no-text"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('失败分支：getExpand 一般错误 → diff-error + 重试可恢复', async () => {
    getExpand.mockRejectedValueOnce(new Error('network down'))
    const wrapper = tab({ messages: [diffMessage()] })
    await flushPromises()
    expect(wrapper.get('[data-testid="diff-error"]').text()).toContain('network down')
    getExpand.mockResolvedValueOnce({ data: { diffs: [] } })
    await wrapper.get('[data-testid="diff-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="diff-files"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="diff-no-files"]').text()).toContain('未包含可识别的文件 diff')
    wrapper.unmount()
  })

  it('F-008 能力门不可用（snapshotMode=null）→ 不发请求，确定性降级无重试', async () => {
    snapshotMode.mockReturnValue(null)
    const wrapper = tab({ messages: [diffMessage()] })
    await flushPromises()
    expect(getExpand).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="diff-unavailable"]').text()).toContain('未开放逐文件 diff 展开')
    expect(wrapper.find('[data-testid="diff-retry"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('F-008 404 thin_route_not_found → 确定性降级（不重试）', async () => {
    getExpand.mockRejectedValueOnce(Object.assign(new Error('route'), { code: 'thin_route_not_found' }))
    const wrapper = tab({ messages: [diffMessage()] })
    await flushPromises()
    expect(wrapper.get('[data-testid="diff-unavailable"]').text()).toContain('未开放逐文件 diff 展开')
    expect(wrapper.find('[data-testid="diff-retry"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
