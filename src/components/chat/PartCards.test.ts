/**
 * PartCards 组件测试（M4B §3）：各类别摘要渲染——READS 文件路径、EDITS ±行数、
 * SHELL $cmd 首行、THINKING 思考摘要、CONTROL 待办计数、OTHER（task）描述、
 * 错误内联行；异常形状降级不抛错。数据形状对齐 sidecar thin skeleton 投影
 * （state.input 白名单字段 / state.metadata.diffStats / files[]）。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { RawPart } from '../../chat/blocks'
import PartCards from './PartCards.vue'

function toolOf(fields: Record<string, unknown>): RawPart {
  return { id: 'p0', type: 'tool', tool: 'read', state: { status: 'success' }, ...fields }
}

function linesOf(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAll('[data-testid="part-card-line"]').map((n) => n.text())
}

describe('PartCards', () => {
  it('READS：路径标题 + 工具名副标题 + state.title 摘要行', () => {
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
    expect(linesOf(wrapper)).toEqual(['/a.ts', '/b.ts', '/c.ts', '等 4 个文件', '+2 −1'])
  })

  it('SHELL：命令首行标题 + `$ cmd` 摘要行（多行命令只取首行）', () => {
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
    expect(linesOf(wrapper)).toEqual(['$ pnpm test'])
  })

  it('THINKING：思考标题 + 正文摘要（长文本截断加 …）', () => {
    const long = '先分析问题结构再决定方案'.repeat(30)
    const wrapper = mount(PartCards, {
      props: { part: { id: 'p0', type: 'reasoning', text: long }, category: 'THINKING' },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('思考')
    const body = linesOf(wrapper)
    expect(body).toHaveLength(1)
    expect(body[0]).toContain('先分析问题结构')
    expect(body[0]!.endsWith('…')).toBe(true)
  })

  it('CONTROL：待办计数标题 + 首条内容摘要行', () => {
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
 * 需求①：THINKING 卡片级展开门槛——cardKey 缺失或文本 ≤120 字时不可
 * 展开（无点击语义，无 toggle 副标题）；可展开路径由 ChatMessageList 级
 * provide 的展开态 Record 驱动（集成覆盖见 ChatMessageList.test.ts）。
 * ======================================================================= */
describe('PartCards 需求①：思考卡展开门槛', () => {
  it('无 cardKey（缺失）：文本 >120 字也不可展开——点击无 toggle、无全文', async () => {
    const long = '思'.repeat(200)
    const wrapper = mount(PartCards, {
      props: { part: { id: 'p0', type: 'reasoning', text: long }, category: 'THINKING' },
    })
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(wrapper.classes()).not.toContain('part-card--toggle')
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    expect(wrapper.find('[data-testid="thinking-full"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="part-card-line"]').text().endsWith('…')).toBe(true)
  })

  it('文本 ≤120 字（cardKey 在场）：不折叠直接展示，点击卡片无动作', async () => {
    const wrapper = mount(PartCards, {
      props: {
        part: { id: 'p0', type: 'reasoning', text: '短思考内容' },
        category: 'THINKING',
        cardKey: 'm1|p0',
      },
    })
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="part-card-line"]').text()).toBe('短思考内容')
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    expect(wrapper.find('[data-testid="thinking-full"]').exists()).toBe(false)
  })
})
