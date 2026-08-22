/**
 * PartCards 组件测试（M4B §3 + UX Batch D T5）：
 *  - 各类别摘要渲染——READS 文件路径、EDITS ±行数、SHELL $cmd 首行、
 *    THINKING 思考摘要、CONTROL 待办计数、OTHER（task）描述、错误徽标；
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
import type { ExpandCategory } from '../../api/protocol'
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
  it('READS：工具名标题 + 单行 subtitle（stateTitle 摘要并入，无第二行）', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'read',
          state: { status: 'success', title: 'Read 10 lines', input: { path: '/w/src/a.ts' } },
        }),
        category: 'READS',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('read')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('/w/src/a.ts · Read 10 lines')
    // 需求（状态文字收敛）：完成态文字不显示——纯 ✓ 图标。
    expect(wrapper.find('[data-testid="tool-card-status"]').text()).toBe('')
    expectPreviewSplit(wrapper, '/w/src/a.ts')
    // 需求 2：折叠态不渲染任何 part-card-line 第二行元素。
    expect(wrapper.find('[data-testid="part-card-line"]').exists()).toBe(false)
    expect(linesOf(wrapper)).toEqual([])
  })

  it('READS：filePath/file_path 变体路径；无路径时标题保持工具名', () => {
    const variant = mount(PartCards, {
      props: {
        part: toolOf({ state: { input: { filePath: '/w/b.ts' } } }),
        category: 'READS',
      },
    })
    expect(variant.find('[data-testid="tool-card-title"]').text()).toBe('read')
    expect(variant.find('[data-testid="tool-card-subtitle"]').text()).toBe('/w/b.ts')
    const bare = mount(PartCards, {
      props: { part: toolOf({ state: {} }), category: 'READS' },
    })
    expect(bare.find('[data-testid="tool-card-title"]').text()).toBe('read')
    expect(bare.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
  })

  it('READS（grep）：无 path 回落 pattern——多行只取第一行，subtitle 单行且挂 truncate-single', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'grep',
          state: { status: 'success', input: { pattern: '第一行pattern\n第二行\n第三行' } },
        }),
        category: 'READS',
      },
    })
    const subtitle = wrapper.get('[data-testid="tool-card-subtitle"]')
    expect(subtitle.text()).toBe('第一行pattern')
    expect(subtitle.text()).not.toContain('\n')
    expect(subtitle.classes()).toContain('truncate-single')
  })

  it('READS（grep）：首行超 50 字先取首行再 clip；read（path 单行）subtitle 原样', () => {
    const grep = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'grep',
          state: { status: 'success', input: { pattern: `${'长'.repeat(60)}\n第二行` } },
        }),
        category: 'READS',
      },
    })
    const clipped = grep.get('[data-testid="tool-card-subtitle"]').text()
    expect(clipped).toBe(`${'长'.repeat(50)}…`)
    expect(clipped).not.toContain('\n')

    const read = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'read',
          state: { status: 'success', input: { path: '/w/src/a.ts' } },
        }),
        category: 'READS',
      },
    })
    const pathSubtitle = read.get('[data-testid="tool-card-subtitle"]')
    expect(pathSubtitle.text()).toBe('/w/src/a.ts')
    expect(pathSubtitle.classes()).toContain('truncate-single')
  })

  it('READS（grep）：命中摘要并入单行 subtitle；合并超长统一 clip 50 保持单行', () => {
    const grep = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'grep',
          state: { status: 'success', title: '3 处命中', input: { pattern: 'useDirectoryColor' } },
        }),
        category: 'READS',
      },
    })
    const subtitle = grep.get('[data-testid="tool-card-subtitle"]')
    expect(subtitle.text()).toBe('useDirectoryColor · 3 处命中')
    expect(subtitle.classes()).toContain('truncate-single')
    expect(grep.find('[data-testid="part-card-line"]').exists()).toBe(false)
    expect(linesOf(grep)).toEqual([])

    // 左文本 + 摘要合并超 50 字 → 整体 clip，信息并入但不突破单行截断约定。
    const read = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'read',
          state: { status: 'success', title: 'Read 10 lines', input: { path: `${'长'.repeat(60)}/a.ts` } },
        }),
        category: 'READS',
      },
    })
    expect(read.get('[data-testid="tool-card-subtitle"]').text()).toBe(`${'长'.repeat(50)}…`)
  })

  it('EDITS：工具名标题 + 路径副标题 + diffStats ±行数徽标', () => {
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
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('edit')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('/w/src/a.ts')
    expect(wrapper.find('[data-testid="diff-add"]').text()).toBe('+3')
    expect(wrapper.find('[data-testid="diff-add"]').classes()).toContain('part-card__diff-add')
    expect(wrapper.find('[data-testid="diff-delete"]').text()).toBe('−2')
    expect(wrapper.find('[data-testid="diff-delete"]').classes()).toContain('part-card__diff-delete')
  })

  it('EDITS（patch part）：files[] 文件列表 + 溢出「等 N 个文件」+ 文件数在副标题行右侧', () => {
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
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('patch')
    // 副标题行 flex 容器：左侧路径摘要、右侧文件数
    expect(wrapper.find('[data-testid="tool-card-subtitle-row"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('/a.ts 等 3 个文件')
    expect(wrapper.find('[data-testid="tool-card-file-count"]').text()).toBe('4 个文件')
    // bodyLines 不再含文件数
    expect(linesOf(wrapper)).toEqual([])
  })

  it('SHELL：bash 标题 + 命令首行副标题', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'bash',
          state: { status: 'success', input: { command: 'pnpm test\n--watch=false' } },
        }),
        category: 'SHELL',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('bash')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('pnpm test')
    expectPreviewSplit(wrapper, 'pnpm test')
    expect(linesOf(wrapper)).toEqual([])
  })

  it('THINKING：reasoning 标题 + 首行正文副标题（长文本截断加 …）', () => {
    const long = `${'先分析问题结构再决定方案'.repeat(12)}\n第二行不应进入副标题`
    const wrapper = mount(PartCards, {
      props: { part: { id: 'p0', type: 'reasoning', text: long }, category: 'THINKING' },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('reasoning')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toMatch(/^先分析问题结构/)
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toMatch(/…$/)
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).not.toContain('第二行')
    expectPreviewSplit(wrapper, '先分析问题结构')
    expect(linesOf(wrapper)).toEqual([])
  })

  it('CONTROL：todowrite 标题 + 待办数量副标题', () => {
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
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('todowrite')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('2 项待办')
    expectPreviewSplit(wrapper, '2 项待办')
    expect(linesOf(wrapper)).toEqual([])
  })

  it('OTHER（task）：工具名标题 + description 副标题；运行中状态徽标', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'task',
          state: { status: 'running', input: { description: '分析代码库', subagent_type: 'review' } },
        }),
        category: 'OTHER',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('task')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('分析代码库')
    expect(wrapper.get('.tool-card__preview').text()).toContain('分析代码库')
    // 需求（状态文字收敛）：「运行中」文字不再显示——spinner 仍在，徽标容器不空。
    expect(wrapper.find('[data-testid="tool-card-status"]').text()).toBe('')
    expect(wrapper.find('.spinner').exists()).toBe(true)
  })

  it('OTHER（cancel task）：output 首行作为副标题，正文不重复摘要', () => {
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'cancel_task',
          state: { status: 'success', input: { description: '取消后台任务' }, output: '已取消任务 job-1\n已停止后续执行' },
        }),
        category: 'OTHER',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('已取消任务 job-1')
    expect(linesOf(wrapper)).toEqual([])
  })

  it('error 状态：折叠态仅单行 subtitle + 失败徽标（错误正文只在展开态详情）', () => {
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
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('foo')
    // 需求 2：原 bodyLines「错误：」内联行不再出现在折叠态。
    expect(wrapper.find('[data-testid="part-card-line"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('错误：')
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
  it('SHELL：折叠零请求，首展仅拉取省略 output 并渲染完整命令与输出', async () => {
    getExpand.mockResolvedValueOnce({
      category: 'part_state_output', messageID: 'm1', partID: 'p0', data: { output: '完整测试输出' },
    })
    const expanded = ref(false)
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({ tool: 'bash', state: { status: 'success', input: { command: 'pnpm test\n--runInBand' } } }),
        category: 'SHELL', cardKey: 'm1|p0', sessionId: 'ses-1', directory: '/work',
        expandRefs: [{ category: 'part_state_output', messageID: 'm1', partID: 'p0', href: '/expand/m1/p0' }],
      },
      global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => expanded.value, toggleCard: () => { expanded.value = !expanded.value } } } },
    })

    expect(getExpand).not.toHaveBeenCalled()
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    await flushPromises()
    expect(getExpand).toHaveBeenCalledWith('ses-1', 'part_state_output', 'm1', 'p0', { directory: '/work' })
    expect(wrapper.get('[data-testid="tool-card-detail"]').text()).toContain('pnpm test\n--runInBand')
    expect(wrapper.get('[data-testid="tool-card-detail"]').text()).toContain('完整测试输出')
  })

  it('error：expand 404 时回退完整消息，并优先展示完整错误', async () => {
    getExpand.mockRejectedValueOnce({ code: 'thin_route_not_found' })
    getMessageFull.mockResolvedValueOnce({
      parts: [{ id: 'p0', state: { error: '来自完整消息的错误' } }],
    })
    const expanded = ref(false)
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({ tool: 'bash', state: { status: 'error', input: { command: 'false' }, error: null } }),
        category: 'SHELL', cardKey: 'm1|p0', sessionId: 'ses-1', directory: '/work',
        expandRefs: [{ category: 'part_state_error', messageID: 'm1', partID: 'p0', href: '/expand/m1/p0' }],
      },
      global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => expanded.value, toggleCard: () => { expanded.value = !expanded.value } } } },
    })
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    await flushPromises()
    expect(getMessageFull).toHaveBeenCalledWith('ses-1', 'm1', '/work')
    expect(wrapper.get('[data-testid="tool-card-detail"]').text()).toContain('来自完整消息的错误')
  })

  it('READS/EDITS/CONTROL：首展只按各自 omitted 引用拉取 output、完整文件或 todos', async () => {
    const cases: Array<{
      category: any
      refCategory: ExpandCategory
      part: RawPart
      data: Record<string, unknown>
      expectedText: string
    }> = [
      {
        category: 'READS',
        refCategory: 'part_state_output',
        part: toolOf({ tool: 'read', state: { status: 'success', input: { path: '/w/a.ts' }, output: null } }),
        data: { output: '文件完整内容' },
        expectedText: '文件完整内容',
      },
      {
        category: 'EDITS',
        refCategory: 'part_state_metadata_full',
        part: toolOf({ tool: 'edit', state: { status: 'success', input: { path: '/w/a.ts' } } }),
        data: { metadata: { files: [{ path: '/w/a.ts' }, { path: '/w/b.ts' }] } },
        expectedText: '/w/b.ts',
      },
      {
        category: 'CONTROL',
        refCategory: 'part_state_input_full',
        part: toolOf({ tool: 'todowrite', state: { status: 'success', input: {} } }),
        data: { input: { todos: [{ content: '完整待办', status: 'pending' }] } },
        expectedText: '完整待办',
      },
    ]

    for (const c of cases) {
      const callsBeforeExpand = getExpand.mock.calls.length
      getExpand.mockResolvedValueOnce({ category: c.refCategory, messageID: 'm1', partID: 'p0', data: c.data })
      const expanded = ref(false)
      const wrapper = mount(PartCards, {
        props: {
          part: c.part, category: c.category, cardKey: 'm1|p0', sessionId: 'ses-1', directory: '/work',
          expandRefs: [{ category: c.refCategory, messageID: 'm1', partID: 'p0', href: '/expand/m1/p0' }],
        },
        global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => expanded.value, toggleCard: () => { expanded.value = !expanded.value } } } },
      })
      expect(getExpand).toHaveBeenCalledTimes(callsBeforeExpand)
      await wrapper.get('[data-testid="part-card"]').trigger('click')
      await flushPromises()
      expect(getExpand).toHaveBeenLastCalledWith('ses-1', c.refCategory, 'm1', 'p0', { directory: '/work' })
      expect(wrapper.get('[data-testid="tool-card-detail"]').text()).toContain(c.expectedText)
      wrapper.unmount()
    }
  })

  it('READS/SHELL/CONTROL/OTHER：点击展开 → .tool-card__detail 存在且不会复用折叠摘要', async () => {
    const cases: Array<{ part: RawPart; category: any; expectDetail: string }> = [
      {
        part: toolOf({ tool: 'read', state: { status: 'success', title: 'Read 10 lines', input: { path: '/w/a.ts' } } }),
        category: 'READS',
        expectDetail: '',
      },
      {
        part: toolOf({ tool: 'bash', state: { status: 'success', input: { command: 'pnpm test' } } }),
        category: 'SHELL',
        expectDetail: 'pnpm test',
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
        // OTHER 展开态正文走 detailLines 的 error 行（description/subtitle 均只在折叠 preview）。
        part: toolOf({ tool: 'task', state: { status: 'error', error: 'boom', input: { description: '分析代码库' } } }),
        category: 'OTHER',
        expectDetail: 'boom',
      },
    ]
    for (const c of cases) {
      const { wrapper, expand } = mountExpandable(c.part, c.category)
      await expand()
      expect(wrapper.get('[data-testid="part-card"]').classes()).toContain('tool-card--expanded')
      const detail = wrapper.find('.tool-card__detail')
      expect(detail.exists()).toBe(true)
      if (c.expectDetail) expect(detail.text()).toContain(c.expectDetail)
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
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text().endsWith('…')).toBe(true)
    expect(wrapper.classes()).not.toContain('part-card--toggle')
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(false)
    expect(wrapper.get('.tool-card__preview').text().endsWith('…')).toBe(true)
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    expect(wrapper.find('[data-testid="thinking-full"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="part-card-line"]').exists()).toBe(false)
  })

  it('文本 ≤120 字（cardKey 在场）：正文作为副标题，标题仍有统一展开按钮', async () => {
    const expanded = ref(false)
    const wrapper = mount(PartCards, {
      props: {
        part: { id: 'p0', type: 'reasoning', text: '短思考内容' },
        category: 'THINKING',
        cardKey: 'm1|p0',
      },
      global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => expanded.value, toggleCard: () => { expanded.value = !expanded.value } } } },
    })
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('短思考内容')
    expect(wrapper.find('[data-testid="part-card-line"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="part-card"]').element.tagName).toBe('BUTTON')
    expect(wrapper.get('[data-testid="part-card"]').attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(true)
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    expect(wrapper.find('[data-testid="thinking-full"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="thinking-full"]').text()).toBe('短思考内容')
  })

  it('工具副标题统一截为 50 字并加省略号', () => {
    const title = `/workspace/${'very-long-directory/'.repeat(12)}file.ts`
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({ state: { input: { path: title } } }),
        category: 'READS',
        cardKey: 'm1|tool0',
      },
    })
    expect(wrapper.get('[data-testid="tool-card-title"]').text()).toBe('read')
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe(`${title.slice(0, 50)}…`)
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').classes()).toContain('tool-card__subtitle')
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
 * slimapi 4.9.0（wire 4,4 不变，纯客户端消费）：
 *  - filesTotal：cap 10 超限时折叠行披露「共 N 个文件（已载前 M）」，
 *    副标题「x 等 N 个文件」的 N 取 filesTotal ?? files.length；
 *  - files 条目 status：展开态文件行渲染 status 小徽标；
 *  - 旧形状防御锁定：string 条目跳过、无 filesTotal 维持「N 个文件」；
 *  - 需求 1：outputBytes 尺寸徽标已从卡片摘要移除（不再渲染）。
 * ======================================================================= */
describe('PartCards slimapi 4.9.0：filesTotal/status 徽标', () => {
  it('EDITS（patch）：filesTotal 超限时副标题行文件数披露总数 + 副标题 N 取 filesTotal；无 filesTotal 维持现状', () => {
    const files = Array.from({ length: 10 }, (_, i) => ({ path: `/f${i}.ts`, additions: 1, deletions: 0 }))
    const capped = mount(PartCards, {
      props: {
        part: { id: 'p0', type: 'patch', files, filesTotal: 25, state: { status: 'success' } },
        category: 'EDITS',
      },
    })
    expect(capped.get('[data-testid="tool-card-subtitle"]').text()).toBe('/f0.ts 等 24 个文件')
    expect(capped.get('[data-testid="tool-card-file-count"]').text()).toBe('共 25 个文件（已载前 10）')
    expect(linesOf(capped)).toEqual([])

    const plain = mount(PartCards, {
      props: {
        part: { id: 'p1', type: 'patch', files: files.slice(0, 2), state: { status: 'success' } },
        category: 'EDITS',
      },
    })
    expect(plain.get('[data-testid="tool-card-subtitle"]').text()).toBe('/f0.ts 等 1 个文件')
    expect(plain.get('[data-testid="tool-card-file-count"]').text()).toBe('2 个文件')
    expect(linesOf(plain)).toEqual([])
  })

  it('EDITS（tool）：skeleton state.metadata.files/filesTotal 驱动折叠态副标题与文件数行右对齐；string 旧形状跳过', () => {
    const metaFiles = [
      ...Array.from({ length: 3 }, (_, i) => ({ path: `/m${i}.ts`, additions: 1, deletions: 0 })),
      ...Array.from({ length: 2 }, (_, i) => ({ path: `/x${i}.ts` })),
    ]
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'edit',
          state: {
            status: 'success',
            input: { path: '/w/src/a.ts' },
            metadata: { files: metaFiles, filesTotal: 8 },
          },
        }),
        category: 'EDITS',
      },
    })
    // 折叠态无需 expand：skeleton state.metadata 即得文件列表与源计数。
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe('/m0.ts 等 7 个文件')
    expect(wrapper.get('[data-testid="tool-card-file-count"]').text()).toBe('共 8 个文件（已载前 5）')
    expect(linesOf(wrapper)).toEqual([])

    // filesTotal 未超 cap（= 已载条数）→ 维持「N 个文件」现状文案。
    const within = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'edit',
          state: { status: 'success', input: { path: '/w/a.ts' }, metadata: { files: metaFiles.slice(0, 2), filesTotal: 2 } },
        }),
        category: 'EDITS',
      },
    })
    expect(within.get('[data-testid="tool-card-subtitle"]').text()).toBe('/m0.ts 等 1 个文件')
    expect(within.get('[data-testid="tool-card-file-count"]').text()).toBe('2 个文件')
    expect(linesOf(within)).toEqual([])

    // 旧形状防御锁定：string[] 条目全部跳过 → 无文件列表，副标题回退 input path。
    const legacy = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'edit',
          state: { status: 'success', input: { path: '/w/src/a.ts' }, metadata: { files: ['/a.ts', '/b.ts'] } },
        }),
        category: 'EDITS',
      },
    })
    expect(linesOf(legacy)).toEqual([])
    expect(legacy.get('[data-testid="tool-card-subtitle"]').text()).toBe('/w/src/a.ts')

    // 畸形计数防御：负数/小数 filesTotal 视为缺失（asCount 过滤）。
    const malformed = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'edit',
          state: { status: 'success', input: { path: '/w/a.ts' }, metadata: { files: metaFiles.slice(0, 2), filesTotal: -1 } },
        }),
        category: 'EDITS',
      },
    })
    expect(malformed.get('[data-testid="tool-card-file-count"]').text()).toBe('2 个文件')
    expect(linesOf(malformed)).toEqual([])
    const fractional = mount(PartCards, {
      props: {
        part: toolOf({
          tool: 'edit',
          state: { status: 'success', input: { path: '/w/a.ts' }, metadata: { files: metaFiles.slice(0, 2), filesTotal: 2.5 } },
        }),
        category: 'EDITS',
      },
    })
    expect(fractional.get('[data-testid="tool-card-subtitle"]').text()).toBe('/m0.ts 等 1 个文件')
    expect(fractional.get('[data-testid="tool-card-file-count"]').text()).toBe('2 个文件')
    expect(linesOf(fractional)).toEqual([])
  })

  it('outputBytes：尺寸徽标已移除——折叠态不再渲染任何文件尺寸信息', () => {
    const withBytes = mount(PartCards, {
      props: {
        part: toolOf({ tool: 'bash', state: { status: 'success', input: { command: 'pnpm test' }, outputBytes: 1234 } }),
        category: 'SHELL',
      },
    })
    expect(withBytes.find('[data-testid="output-size"]').exists()).toBe(false)
    expect(withBytes.find('[data-testid="tool-card-meta"]').exists()).toBe(false)

    // grep 等 output 省略的 READS 卡同理：无尺寸文本进入折叠态渲染结果。
    const grep = mount(PartCards, {
      props: {
        part: toolOf({ tool: 'grep', state: { status: 'success', input: { pattern: 'foo' }, outputBytes: 4096 } }),
        category: 'READS',
      },
    })
    expect(grep.find('[data-testid="output-size"]').exists()).toBe(false)
    expect(grep.text()).not.toContain('4.0KB')
    expect(grep.text()).not.toContain('4096')
  })

  it('EDITS 展开态：metadata.files 条目带 status 时渲染徽标；string 旧形状条目防御跳过', async () => {
    getExpand.mockResolvedValueOnce({
      category: 'part_state_metadata_full', messageID: 'm1', partID: 'p0',
      data: {
        metadata: {
          files: [
            { path: '/w/a.ts', additions: 1, deletions: 0, status: 'modified' },
            { path: '/w/b.ts', additions: 0, deletions: 1, status: 'added' },
            '/w/string-entry.ts',
          ],
          filesTotal: 3,
        },
      },
    })
    const expanded = ref(false)
    const wrapper = mount(PartCards, {
      props: {
        part: toolOf({ tool: 'edit', state: { status: 'success', input: { path: '/w/a.ts' } } }),
        category: 'EDITS', cardKey: 'm1|p0', sessionId: 'ses-1', directory: '/work',
        expandRefs: [{ category: 'part_state_metadata_full', messageID: 'm1', partID: 'p0', href: '/expand/m1/p0' }],
      },
      global: { provide: { [CARD_EXPAND_KEY as symbol]: { isCardExpanded: () => expanded.value, toggleCard: () => { expanded.value = !expanded.value } } } },
    })
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    await flushPromises()
    const rows = wrapper.findAll('[data-testid="part-card-detail-line"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('/w/a.ts')
    expect(rows[0]!.get('[data-testid="file-status-badge"]').text()).toBe('modified')
    expect(rows[0]!.get('[data-testid="file-status-badge"]').classes()).toContain('part-card__file-status')
    expect(rows[1]!.get('[data-testid="file-status-badge"]').text()).toBe('added')
    expect(wrapper.get('[data-testid="tool-card-detail"]').text()).not.toContain('/w/string-entry.ts')
  })

  it('patch files 旧形状（string 条目）：防御跳过，折叠行/副标题回落（现状锁定）', () => {
    const part = {
      id: 'p0',
      type: 'patch',
      files: ['/a.ts', '/b.ts'],
      state: { status: 'success' },
    } as unknown as RawPart
    const wrapper = mount(PartCards, { props: { part, category: 'EDITS' } })
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(linesOf(wrapper)).toEqual([])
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
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe('第一段思考内容，继续增长的第二段')
    wrapper.unmount()
  })
})
