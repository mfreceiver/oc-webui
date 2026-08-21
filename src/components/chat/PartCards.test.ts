/**
 * PartCards 组件测试（M4B §3 + UX Batch D T5）：
 *  - 各类别摘要渲染——READS 文件路径、EDITS ±行数、SHELL $cmd 首行、
 *    THINKING 思考摘要、CONTROL 待办计数、OTHER（task）描述、错误内联行；
 *    异常形状降级不抛错。数据形状对齐 sidecar thin skeleton 投影。
 *  - T5（#9/#10）：旧 subtitle（工具名等）迁入 #preview——折叠卡
 *    .tool-card__preview 非空且 head 文本不含该片段；展开卡渲染
 *    .tool-card__detail；streaming 思考卡点击不触发 getExpand 且不丢
 *    本地增长文本。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RawPart } from '../../chat/blocks'
import PartCards from './PartCards.vue'
import { CARD_EXPAND_KEY } from './ChatMessageList.vue'

const { getExpand, getMessageFull, snapshotMode } = vi.hoisted(() => ({
  getExpand: vi.fn(),
  getMessageFull: vi.fn(),
  snapshotMode: vi.fn(),
}))
vi.mock('../../api/endpoints', () => ({ getExpand, getMessageFull, snapshotMode }))

/** F-008 能力门开启的 v4 协商快照（["3"].expand 探测合法 + ["4"] 无矛盾）。 */
function modeV4(): unknown {
  return {
    selectedWireVersion: 4,
    versions: {
      current: 4,
      available: [3, 4],
      capabilities: {
        '3': { expand: { categories: ['part_reasoning'], fragmentMaxBytes: 65_536 } },
        '4': { globalSessions: true },
      },
    },
  }
}

beforeEach(() => {
  getExpand.mockReset()
  getMessageFull.mockReset()
  snapshotMode.mockReset().mockReturnValue(modeV4() as never)
})

function toolOf(fields: Record<string, unknown>): RawPart {
  return { id: 'p0', type: 'tool', tool: 'read', state: { status: 'success' }, ...fields }
}

function linesOf(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAll('[data-testid="part-card-line"]').map((n) => n.text())
}

/** T5-C3 辅助：折叠卡 head 与 preview 的分工断言（subtitle 片段只允许出现在 preview）。 */
function expectPreviewSplit(wrapper: ReturnType<typeof mount>, subtitleFragment: string) {
  expect(wrapper.find('.tool-card__preview').exists()).toBe(true)
  expect(wrapper.get('.tool-card__preview').text()).toContain(subtitleFragment)
  expect(wrapper.get('.tool-card__preview').text().trim()).not.toBe('')
  expect(wrapper.get('.tool-card__head').text()).not.toContain(subtitleFragment)
}

/** T5-C3 辅助：cardKey + 列表级展开态注入挂载并点击展开。 */
function mountExpandable(part: RawPart, category: Parameters<typeof mount>[1] extends never ? never : any) {
  const expanded = ref(false)
  const toggleCard = vi.fn(() => { expanded.value = !expanded.value })
  const wrapper = mount(PartCards, {
    props: { part, category, cardKey: 'm1|p0' },
    global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => expanded.value, toggleCard } } },
  })
  return { wrapper, expand: async () => {
    await wrapper.get('[data-testid="part-card"]').trigger('click')
  } }
}

describe('PartCards', () => {
  it('READS：路径标题 + 工具名副标题 + state.title 摘要行（subtitle 落 preview，head 不含）', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'read',
          state: { status: 'success', title: 'Read 10 lines', input: { path: '/w/src/a.ts' } },
        }),
        category: 'READS',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('/w/src/a.ts')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('read')
    expectPreviewSplit(wrapper, 'read')
    expect(linesOf(wrapper)).toEqual(['Read 10 lines'])
  })

  it('READS：filePath/file_path 变体路径；无路径无 title → 类别 label 降级', () => {
    const variant = mount(PartCards, {
      props: {
        part: toolOf({ state: { input: { filePath: '/w/b.ts' } } }),
        category: 'READS',
      },
    })
    expect(variant.find('[data-testid="tool-card-title"]').text()).toBe('/w/b.ts')
    const bare = mount(PartCards, {
      props: { part: toolOf({ state: {} }), category: 'READS' },
    })
    expect(bare.find('[data-testid="tool-card-title"]').text()).toBe('读取')
    expect(bare.find('[data-testid="tool-card-subtitle"]').text()).toBe('read')
  })

  it('EDITS：路径标题 + diffStats ±行数副标题', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'edit',
          state: {
            status: 'success',
            input: { path: '/w/src/a.ts' },
            metadata: { diffStats: { additions: 3, deletions: 2 } },
          },
        }),
        category: 'EDITS',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('/w/src/a.ts')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('edit')
    expect(wrapper.find('[data-testid="diff-add"]').text()).toBe('+3')
    expect(wrapper.find('[data-testid="diff-add"]').classes()).toContain('part-card__diff-add')
    expect(wrapper.find('[data-testid="diff-delete"]').text()).toBe('−2')
    expect(wrapper.find('[data-testid="diff-delete"]').classes()).toContain('part-card__diff-delete')
  })

  it('EDITS（patch part）：files[] 文件列表 + 溢出「等 N 个文件」+ 汇总 ±行数', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: {
          id: 'p0',
          type: 'patch',
          files: [
            { path: '/a.ts', additions: 1, deletions: 0 },
            { path: '/b.ts', additions: 0, deletions: 1 },
            { path: '/c.ts', additions: 1, deletions: 0 },
            { path: '/d.ts', additions: 0, deletions: 0 },
          ],
          state: { status: 'success' },
        },
        category: 'EDITS',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('/a.ts')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toContain('patch')
    expectPreviewSplit(wrapper, 'patch')
    expect(linesOf(wrapper)).toEqual(['/a.ts', '/b.ts', '/c.ts', '等 4 个文件', '+2 −1'])
  })

  it('SHELL：命令首行标题 + `$ cmd` 摘要行（多行命令只取首行；bash 落 preview）', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'bash',
          state: { status: 'success', input: { command: 'pnpm test\n--watch=false' } },
        }),
        category: 'SHELL',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('pnpm test')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('bash')
    expectPreviewSplit(wrapper, 'bash')
    expect(linesOf(wrapper)).toEqual(['$ pnpm test'])
  })

  it('THINKING：思考标题 + 正文摘要（长文本截断加 …，摘要落 preview）', () => {
    const long = '先分析问题结构再决定方案'.repeat(30)
    const wrapper = mount(PartCards, {
      props: { part: { id: 'p0', type: 'reasoning', text: long }, category: 'THINKING' },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('思考')
    expectPreviewSplit(wrapper, '先分析问题结构')
    const body = linesOf(wrapper)
    expect(body).toHaveLength(1)
    expect(body[0]).toContain('先分析问题结构')
    expect(body[0]!.endsWith('…')).toBe(true)
  })

  it('CONTROL：待办计数标题 + 首条内容摘要行（todowrite 落 preview）', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'todowrite',
          state: {
            status: 'success',
            input: {
              todos: [
                { content: '修复登录跳转', status: 'pending' },
                { content: '补测试', status: 'pending' },
              ],
            },
          },
        }),
        category: 'CONTROL',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('2 项待办')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('todowrite')
    expectPreviewSplit(wrapper, 'todowrite')
    expect(linesOf(wrapper)).toEqual(['修复登录跳转'])
  })

  it('OTHER（task）：input.description 标题 + task 副标题；运行中状态徽标', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'task',
          state: { status: 'running', input: { description: '分析代码库', subagent_type: 'review' } },
        }),
        category: 'OTHER',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('分析代码库')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('task')
    expectPreviewSplit(wrapper, 'task')
    expect(wrapper.find('[data-testid="tool-card-status"]').text()).toBe('运行中')
  })

  it('error 状态：阈值内联的小 error 追加「错误：」摘要行 + 失败徽标', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'bash',
          state: { status: 'error', error: 'command not found: foo', input: { command: 'foo' } },
        }),
        category: 'SHELL',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-status"]').text()).toBe('✗ 失败')
    expect(linesOf(wrapper)).toEqual(['$ foo', '错误：command not found: foo'])
  })

  it('异常形状（state 非 object / 缺字段）：降级渲染不抛错', () => {
    const wrapper = mount(PartCards, {
      props: { part: { id: 'p0', type: 'tool', tool: 'mystery', state: 'garbage' }, category: 'OTHER' },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('mystery')
    expect(wrapper.find('[data-testid="tool-card-status"]').exists()).toBe(false)
    expect(linesOf(wrapper)).toEqual([])
  })
})

/* =========================================================================
 * T5-C3：逐 tool 展开迁移——cardKey 在场时点击展开渲染 .tool-card__detail，
 * 各类别折叠态 preview 恒有可断言内容。
 * ======================================================================= */
describe('PartCards T5-C3：逐 tool 展开态 .tool-card__detail', () => {
  it('READS/SHELL/CONTROL/OTHER：点击展开 → .tool-card__detail 存在且含摘要内容', async () => {
    const cases: Array<{ part: RawPart; category: any; expectDetail: string }> = [
      {
        part: toolOf({ tool: 'read', state: { status: 'success', title: 'Read 10 lines', input: { path: '/w/a.ts' } } }),
        category: 'READS',
        expectDetail: 'Read 10 lines',
      },
      {
        part: toolOf({ tool: 'bash', state: { status: 'success', input: { command: 'pnpm test' } } }),
        category: 'SHELL',
        expectDetail: '$ pnpm test',
      },
      {
        part: toolOf({
          tool: 'todowrite',
          state: { status: 'success', input: { todos: [{ content: '修复登录跳转', status: 'pending' }] } },
        }),
        category: 'CONTROL',
        expectDetail: '修复登录跳转',
      },
      {
        // OTHER 展开态正文走 bodyLines 的 error 行（description/subtitle 均只在折叠 preview）。
        part: toolOf({ tool: 'task', state: { status: 'error', error: 'boom', input: { description: '分析代码库' } } }),
        category: 'OTHER',
        expectDetail: '错误：boom',
      },
    ]
    for (const c of cases) {
      const { wrapper, expand } = mountExpandable(c.part, c.category)
      await expand()
      expect(wrapper.get('[data-testid="part-card"]').classes()).toContain('tool-card--expanded')
      const detail = wrapper.find('.tool-card__detail')
      expect(detail.exists()).toBe(true)
      expect(detail.text()).toContain(c.expectDetail)
      wrapper.unmount()
    }
  })

  it('THINKING 长思考：展开 detail 渲染全文 thinking-full，preview 消失', async () => {
    const long = '思'.repeat(200)
    const { wrapper, expand } = mountExpandable({ id: 'p0', type: 'reasoning', text: long } as RawPart, 'THINKING')
    await expand()
    expect(wrapper.get('[data-testid="thinking-full"]').text()).toBe(long)
    expect(wrapper.get('.tool-card__detail').text()).toBe(long)
    expect(wrapper.find('.tool-card__preview').exists()).toBe(false)
    expect(linesOf(wrapper)).toEqual([])
    wrapper.unmount()
  })
})

/* =========================================================================
 * 需求①/③：无 cardKey 时卡片保持静态；有 cardKey 的卡片统一使用 chevron
 * 展开标题，长思考额外展开正文（列表集成覆盖见 ChatMessageList.test.ts）。
 * ======================================================================= */
describe('PartCards 需求①：思考卡展开门槛', () => {
  it('无 cardKey（缺失）：文本 >120 字也没有标题展开 chevron 或正文全文', async () => {
    const long = '思'.repeat(200)
    const wrapper = mount(PartCards, {
      props: { part: { id: 'p0', type: 'reasoning', text: long }, category: 'THINKING' },
    })
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(wrapper.classes()).not.toContain('part-card--toggle')
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(false)
    expect(wrapper.get('.tool-card__preview').text().endsWith('…')).toBe(true)
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    expect(wrapper.find('[data-testid="thinking-full"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="part-card-line"]').text().endsWith('…')).toBe(true)
  })

  it('文本 ≤120 字（cardKey 在场）：正文直显，标题仍有统一展开按钮', async () => {
    const expanded = ref(false)
    const wrapper = mount(PartCards, {
      props: {
        part: { id: 'p0', type: 'reasoning', text: '短思考内容' },
        category: 'THINKING',
        cardKey: 'm1|p0',
      },
      global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => expanded.value, toggleCard: () => { expanded.value = !expanded.value } } } },
    })
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="part-card-line"]').text()).toBe('短思考内容')
    expect(wrapper.get('[data-testid="part-card"]').element.tagName).toBe('BUTTON')
    expect(wrapper.get('[data-testid="part-card"]').attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(true)
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    expect(wrapper.find('[data-testid="thinking-full"]').exists()).toBe(false)
    // 展开态短思考走 detail 区渲染同款摘要行。
    expect(wrapper.get('.tool-card__detail').text()).toBe('短思考内容')
  })

  it('有 cardKey 的工具标题保留原文，并交由壳层截断/展开', () => {
    const title = `/workspace/${'very-long-directory/'.repeat(12)}file.ts`
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({ state: { input: { path: title } } }),
        category: 'READS',
        cardKey: 'm1|tool0',
      },
    })
    expect(wrapper.get('[data-testid="tool-card-title"]').text()).toBe(title)
    expect(wrapper.get('[data-testid="part-card"]').element.tagName).toBe('BUTTON')
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(true)
  })

  it('省略思考以标题 chevron 展开：内联拉取全文且没有嵌套 button', async () => {
    getExpand.mockResolvedValueOnce({
      category: 'part_reasoning', messageID: 'm1', partID: 'p0', data: { text: '从网络取得的完整思考' },
    })
    const expanded = ref(false)
    const toggleCard = vi.fn(() => { expanded.value = !expanded.value })
    const wrapper = mount(PartCards, {
      props: {
        part: { id: 'p0', type: 'reasoning', text: null },
        category: 'THINKING',
        cardKey: 'm1|p0',
        sessionId: 'ses-1',
        directory: '/work',
        expandRefs: [{ category: 'part_reasoning', messageID: 'm1', partID: 'p0', href: '/expand/m1/p0' }],
      },
      global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => expanded.value, toggleCard } } },
    })

    const shell = wrapper.get('[data-testid="part-card"]')
    expect(shell.element.tagName).toBe('BUTTON')
    expect(shell.findAll('button')).toHaveLength(0)
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(true)
    await shell.trigger('click')
    await flushPromises()
    expect(toggleCard).toHaveBeenCalledTimes(1)
    expect(getExpand).toHaveBeenCalledWith('ses-1', 'part_reasoning', 'm1', 'p0', {
      directory: '/work',
    })
    expect(wrapper.get('[data-testid="thinking-full"]').text()).toBe('从网络取得的完整思考')

    // 收起再展开只读取本地/父级 expandCache 的已获取文本，不再次请求。
    await shell.trigger('click')
    await shell.trigger('click')
    expect(getExpand).toHaveBeenCalledTimes(1)
  })

  it('省略思考拉取失败显示纯文本错误；再次展开重试，streaming 保持不可点击', async () => {
    getExpand.mockRejectedValueOnce(new Error('nope')).mockResolvedValueOnce({
      category: 'part_reasoning', messageID: 'm1', partID: 'p0', data: { text: '重试完成' },
    })
    const expanded = ref(false)
    const toggleCard = vi.fn(() => { expanded.value = !expanded.value })
    const props = {
      part: { id: 'p0', type: 'reasoning', text: null },
      category: 'THINKING' as const,
      cardKey: 'm1|p0',
      sessionId: 'ses-1',
      directory: '/work',
      expandRefs: [{ category: 'part_reasoning' as const, messageID: 'm1', partID: 'p0', href: '/expand/m1/p0' }],
    }
    const wrapper = mount(PartCards, {
      props,
      global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => expanded.value, toggleCard } } },
    })

    await wrapper.get('[data-testid="part-card"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="thinking-network-error"]').text()).toContain('加载失败')
    expect(wrapper.findAll('button')).toHaveLength(1)
    expect(wrapper.get('[data-testid="part-card"]').attributes('aria-expanded')).toBe('false')
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="thinking-full"]').text()).toBe('重试完成')
    expect(getExpand).toHaveBeenCalledTimes(2)

    const streaming = mount(PartCards, {
      props: { ...props, streaming: true },
      global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => false, toggleCard } } },
    })
    expect(streaming.get('[data-testid="part-card"]').element.tagName).toBe('DIV')
    expect(streaming.find('.tool-card__chevron').exists()).toBe(false)
    expect(streaming.findAll('button')).toHaveLength(0)
    expect(streaming.get('[data-testid="expand-skeleton"]').text()).toContain('生成中')
  })
})

/* =========================================================================
 * T5-C4：streaming 思考卡点击不触发 getExpand 全文拉取，本地增长文本不丢。
 * ======================================================================= */
describe('PartCards T5-C4：streaming 回归', () => {
  it('streaming 思考卡不可展开：点击零 getExpand；文本持续增长，流结束摘要完整可见', async () => {
    const expandRefs: import('../../api/protocol').ExpandRef[] = [{ category: 'part_reasoning', messageID: 'm1', partID: 'p0', href: '/expand/m1/p0' }]
    const streamingPart = { id: 'p0', type: 'reasoning', text: '第一段思考内容' }
    const wrapper = mount(PartCards, {
      props: {
        part: streamingPart,
        category: 'THINKING',
        cardKey: 'm1|p0',
        sessionId: 'ses-1',
        directory: '/work',
        streaming: true,
        expandRefs,
      },
      global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => false, toggleCard: () => {} } } },
    })

    // 流式中：skeleton 占位，点击不触发任何网络请求。
    expect(wrapper.get('[data-testid="expand-skeleton"]').text()).toContain('生成中')
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    expect(getExpand).not.toHaveBeenCalled()
    expect(getMessageFull).not.toHaveBeenCalled()

    // 本地文本持续增长（part.text 更新），不因点击/流式丢失。
    await wrapper.setProps({ part: { ...streamingPart, text: '第一段思考内容，继续增长的第二段' } })
    expect(wrapper.find('[data-testid="expand-skeleton"]').exists()).toBe(true)

    // 流结束（streaming→false）：增长后的文本完整进入 preview 摘要，仍零请求。
    await wrapper.setProps({
      part: { ...streamingPart, text: '第一段思考内容，继续增长的第二段' },
      streaming: false,
    })
    expect(getExpand).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="part-card-line"]').text()).toBe('第一段思考内容，继续增长的第二段')
    wrapper.unmount()
  })
})
