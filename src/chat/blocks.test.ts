/**
 * blocks.ts 纯函数测试（M4B §3 出口标准：grouper 100% 单测）。
 * 边界：空 parts / 全 tool / 硬缝（text、reasoning、placeholder）/ text 夹缝 /
 * 单 tool 不折叠 / 占位 part（含无 type 形态——rev BLOCKER-1）/ question 隐藏
 * 不打断 / task 独立 / 计数 / foldKey 稳定性（无 id 不折叠——rev MAJOR-1）/
 * 展开记忆。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildRenderBlocks,
  classifyPart,
  isFoldExpanded,
  resetFoldExpansionForTests,
  toggleFold,
  type RawPart,
} from './blocks'

function textPart(id: string, text: string): RawPart {
  return { id, type: 'text', text }
}

function reasoningPart(id: string, text: string): RawPart {
  return { id, type: 'reasoning', text }
}

function toolPart(id: string, tool: string, extra: Record<string, unknown> = {}): RawPart {
  return { id, type: 'tool', tool, state: { status: 'success' }, ...extra }
}

describe('classifyPart', () => {
  it('read/glob/grep → READS（可折叠）', () => {
    for (const tool of ['read', 'glob', 'grep']) {
      expect(classifyPart(toolPart('p1', tool))).toEqual({
        kind: 'tool',
        category: 'READS',
        foldable: true,
      })
    }
  })

  it('write/edit → EDITS（可折叠）', () => {
    for (const tool of ['write', 'edit']) {
      expect(classifyPart(toolPart('p1', tool))).toEqual({
        kind: 'tool',
        category: 'EDITS',
        foldable: true,
      })
    }
  })

  it('bash → SHELL；todowrite → CONTROL（均折叠）', () => {
    expect(classifyPart(toolPart('p1', 'bash'))).toEqual({
      kind: 'tool',
      category: 'SHELL',
      foldable: true,
    })
    expect(classifyPart(toolPart('p1', 'todowrite'))).toEqual({
      kind: 'tool',
      category: 'CONTROL',
      foldable: true,
    })
  })

  it('task → OTHER 不折叠（独立 ToolRun）', () => {
    expect(classifyPart(toolPart('p1', 'task'))).toEqual({
      kind: 'tool',
      category: 'OTHER',
      foldable: false,
    })
  })

  it('未知工具 → OTHER 折叠（保守默认）', () => {
    expect(classifyPart(toolPart('p1', 'mystery_tool'))).toEqual({
      kind: 'tool',
      category: 'OTHER',
      foldable: true,
    })
  })

  it('question part 隐藏（type=question 与 tool 名 question 两种形态）', () => {
    expect(classifyPart({ id: 'p1', type: 'question' })).toEqual({ kind: 'hidden' })
    expect(classifyPart(toolPart('p1', 'question'))).toEqual({ kind: 'hidden' })
  })

  it('text（含 string 文本）→ Conversation；非 string 文本 → Tag', () => {
    expect(classifyPart(textPart('p1', 'hi'))).toEqual({ kind: 'conversation' })
    expect(classifyPart({ id: 'p1', type: 'text', text: undefined })).toEqual({ kind: 'tag' })
  })

  it('text:null + part_text ref → omitted Conversation；无 ref 仍为 Tag（F1）', () => {
    const ref = { category: 'part_text', messageID: 'm1', partID: 'p1', href: '/expand/new' } as const
    expect(classifyPart({ id: 'p1', type: 'text', text: null, expandRefs: [ref] })).toMatchObject({
      kind: 'conversation', omitted: ref,
    })
    expect(classifyPart({ id: 'p2', type: 'text', text: null })).toEqual({ kind: 'tag' })
    expect(buildRenderBlocks([{ id: 'p1', type: 'text', text: null, expandRefs: [ref] }], { messageId: 'm1' })[0]).toMatchObject({
      kind: 'conversation', omitted: ref,
    })
  })

  it('part-level ref without partID is rejected fail-closed (slimapi skeleton contract)', () => {
    expect(classifyPart({
      id: 'p1', type: 'text', text: null,
      expandRefs: [{ category: 'part_text', messageID: 'm1', href: '/expand' }],
    })).toEqual({ kind: 'tag' })
  })

  it('reasoning → Reasoning；patch → EDITS 折叠；step 边界隐藏；其余 type → Tag', () => {
    expect(classifyPart(reasoningPart('p1', '想'))).toEqual({ kind: 'reasoning' })
    expect(classifyPart({ id: 'p1', type: 'patch', files: [] })).toEqual({
      kind: 'tool',
      category: 'EDITS',
      foldable: true,
    })
    expect(classifyPart({ id: 'p1', type: 'step-start' })).toEqual({ kind: 'hidden' })
    expect(classifyPart({ id: 'p2', type: 'step-finish' })).toEqual({ kind: 'hidden' })
    expect(classifyPart({ id: 'p1' })).toEqual({ kind: 'tag' })
  })
})

describe('buildRenderBlocks', () => {
  const opts = { messageId: 'msg_1' }

  it('空 parts → 空块序列', () => {
    expect(buildRenderBlocks([], opts)).toEqual([])
  })

  it('单个 tool → 独立 ToolRun，不折叠', () => {
    const blocks = buildRenderBlocks([toolPart('p0', 'read')], opts)
    expect(blocks).toEqual([
      { kind: 'tool-run', key: 'tool-0', part: toolPart('p0', 'read'), category: 'READS' },
    ])
  })

  it('连续 tool ≥2 → Fold（foldKey=messageId|首part id，计数按类别）', () => {
    const parts = [
      toolPart('p0', 'read'),
      toolPart('p1', 'bash'),
      toolPart('p2', 'read'),
      toolPart('p3', 'todowrite'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks).toHaveLength(1)
    const fold = blocks[0]!
    expect(fold.kind).toBe('fold')
    if (fold.kind !== 'fold') return
    expect(fold.foldKey).toBe('msg_1|p0')
    expect(fold.entries.map((e) => e.category)).toEqual(['READS', 'SHELL', 'READS', 'CONTROL'])
    expect(fold.counts).toEqual({ READS: 2, SHELL: 1, CONTROL: 1 })
  })

  it('Fold entry 保留 omitted state.output ref，供折叠内容卡消费（F2）', () => {
    const ref = { category: 'part_state_output', messageID: 'msg_1', partID: 'p1', href: '/expand/output' }
    const blocks = buildRenderBlocks([
      toolPart('p0', 'read'),
      toolPart('p1', 'bash', { state: { status: 'success', output: null }, expandRefs: [ref] }),
    ], opts)
    expect(blocks[0]?.kind).toBe('fold')
    if (blocks[0]?.kind !== 'fold') return
    expect(blocks[0].entries[1]?.part).toMatchObject({ state: { output: null }, expandRefs: [ref] })
  })

  it('全 tool（无任何缝）→ 单个 Fold', () => {
    const parts = [toolPart('a', 'read'), toolPart('b', 'glob'), toolPart('c', 'grep')]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.kind).toBe('fold')
  })

  it('text 硬缝：text 打断折叠段，两侧各成独立块', () => {
    const parts = [
      toolPart('p0', 'read'),
      textPart('p1', '中间说明'),
      toolPart('p2', 'bash'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'conversation', 'tool-run'])
  })

  it('reasoning 硬缝：reasoning 打断折叠段且自身成 THINKING 块', () => {
    const parts = [
      toolPart('p0', 'read'),
      reasoningPart('p1', '先想想'),
      toolPart('p2', 'bash'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'reasoning', 'tool-run'])
  })

  it('question 隐藏不打断折叠段：跨 hidden 连续折叠', () => {
    const parts = [
      toolPart('p0', 'read'),
      toolPart('p1', 'question'),
      { id: 'pq', type: 'question' },
      toolPart('p2', 'bash'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.kind).toBe('fold')
    if (blocks[0]!.kind !== 'fold') return
    expect(blocks[0]!.entries).toHaveLength(2)
    expect(blocks[0]!.counts).toEqual({ READS: 1, SHELL: 1 })
  })

  it('task 独立 ToolRun：打断折叠段', () => {
    const parts = [toolPart('p0', 'read'), toolPart('p1', 'task'), toolPart('p2', 'bash')]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'tool-run', 'tool-run'])
  })

  it('text 夹缝在两条 Fold 之间：顺序与块类型保持 part 顺序', () => {
    const parts = [
      toolPart('p0', 'read'),
      toolPart('p1', 'glob'),
      textPart('p2', '缝'),
      toolPart('p3', 'bash'),
      toolPart('p4', 'edit'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['fold', 'conversation', 'fold'])
    if (blocks[0]!.kind !== 'fold' || blocks[2]!.kind !== 'fold') return
    expect(blocks[0]!.foldKey).toBe('msg_1|p0')
    expect(blocks[2]!.foldKey).toBe('msg_1|p3')
  })

  it('conversation 块携带已收窄文本与占位标记（live 占位 part）', () => {
    const placeholder = {
      id: 'thin_placeholder_msg1',
      type: 'text',
      text: '[内容已折叠，点开查看]',
      hasFull: true,
      omitted: ['parts'],
    }
    const blocks = buildRenderBlocks([placeholder, textPart('p1', '正文')], opts)
    expect(blocks[0]).toMatchObject({ kind: 'conversation', placeholder: true })
    expect(blocks[1]).toMatchObject({ kind: 'conversation', placeholder: false, text: '正文' })
  })

  it('无 type/text 的 thin placeholder（useMessages.test.ts fixture 形态）→ 占位 Conversation 块而非 [part] Tag（rev BLOCKER-1）', () => {
    const blocks = buildRenderBlocks(
      [{ id: 'thin_placeholder_m1', messageID: 'm1' }],
      opts,
    )
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({
      kind: 'conversation',
      placeholder: true,
      text: '',
    })
    // 不落 Tag 弱标签（丢失展开入口的回归形态）。
    expect(blocks[0]!.kind).not.toBe('tag')
  })

  it('placeholder 按 ID 前缀先于 type 判定：占位打断折叠段（硬缝），顺序保持', () => {
    const parts = [
      toolPart('p0', 'read'),
      { id: 'thin_placeholder_m1' },
      toolPart('p2', 'bash'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual([
      'tool-run',
      'conversation',
      'tool-run',
    ])
    expect(blocks[1]).toMatchObject({ placeholder: true })
  })

  it('step-start/step-finish 不渲染且不打断折叠段', () => {
    const parts = [
      toolPart('p0', 'read'),
      { id: 'p1', type: 'step-start' },
      { id: 'p2', type: 'step-finish' },
      toolPart('p3', 'bash'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.kind).toBe('fold')
    if (blocks[0]?.kind !== 'fold') return
    expect(blocks[0].entries.map((entry) => entry.part.id)).toEqual(['p0', 'p3'])
  })

  it('part 缺 id → 不折叠：平铺独立 ToolRun（rev MAJOR-1：idx 键 prepend 后漂移，折叠仅对稳定 id 启用）', () => {
    const parts = [toolPart('', 'read'), toolPart('', 'bash')]
    const blocks = buildRenderBlocks(parts, opts)
    // 两个无 id tool：各自独立 ToolRun，绝不生成 Fold。
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'tool-run'])
  })

  it('有 id 与无 id tool 混排 → 无 id 不并入折叠，顺序保持', () => {
    const parts = [toolPart('p0', 'read'), toolPart('', 'bash'), toolPart('p2', 'edit')]
    const blocks = buildRenderBlocks(parts, opts)
    // p0 被 flush 成独立 ToolRun；无 id bash 独立；p2 单独不成 Fold。
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'tool-run', 'tool-run'])
  })

  it('messageId=null（消息无 id）→ 全部平铺：连续有 id tool 也不折叠', () => {
    const parts = [toolPart('p0', 'read'), toolPart('p1', 'bash'), toolPart('p2', 'edit')]
    const blocks = buildRenderBlocks(parts, { messageId: null })
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'tool-run', 'tool-run'])
  })

  it('foldKey 用首 part id 而非索引：前方插入 text 后键不变（prepend 稳定）', () => {
    const keyOf = (parts: RawPart[]): string => {
      const fold = buildRenderBlocks(parts, opts).find((b) => b.kind === 'fold')
      if (!fold || fold.kind !== 'fold') throw new Error('expected fold')
      return fold.foldKey
    }
    expect(keyOf([toolPart('p0', 'read'), toolPart('p1', 'bash')])).toBe('msg_1|p0')
    // 前方多一条 text（fold 段起点索引后移）：foldKey 不变。
    expect(keyOf([textPart('t0', '前言'), toolPart('p0', 'read'), toolPart('p1', 'bash')])).toBe(
      'msg_1|p0',
    )
  })

  it('不同 messageId → foldKey 不同（展开记忆按消息隔离）', () => {
    const parts = [toolPart('p0', 'read'), toolPart('p1', 'bash')]
    const a = buildRenderBlocks(parts, { messageId: 'msg_A' })
    const b = buildRenderBlocks(parts, { messageId: 'msg_B' })
    const keyOf = (bs: typeof a): string => {
      const fold = bs[0]!
      if (fold.kind !== 'fold') throw new Error('expected fold')
      return fold.foldKey
    }
    expect(keyOf(a)).toBe('msg_A|p0')
    expect(keyOf(b)).toBe('msg_B|p0')
  })
})

describe('折叠展开记忆（模块级）', () => {
  beforeEach(() => {
    resetFoldExpansionForTests()
  })

  it('缺省折叠；toggle 展开再 toggle 收起', () => {
    expect(isFoldExpanded('m|p0')).toBe(false)
    toggleFold('m|p0')
    expect(isFoldExpanded('m|p0')).toBe(true)
    toggleFold('m|p0')
    expect(isFoldExpanded('m|p0')).toBe(false)
  })

  it('跨“组件重建”保持（模块级状态不随组件生命周期重置）', () => {
    toggleFold('m|p0')
    // 模拟组件卸载重建：仅再次查询（无重置调用）。
    expect(isFoldExpanded('m|p0')).toBe(true)
  })

  it('不同 foldKey 互不影响', () => {
    toggleFold('m|p0')
    expect(isFoldExpanded('m|p1')).toBe(false)
  })

  it('running fold 从 unset 自动展开，运行结束保持展开', () => {
    const running = [
      toolPart('p0', 'read', { state: { status: 'running' } }),
      toolPart('p1', 'bash', { state: { status: 'success' } }),
    ]
    const blocks = buildRenderBlocks(running, { messageId: 'm' })
    expect(blocks[0]).toMatchObject({ kind: 'fold', foldKey: 'm|p0', hasRunning: true })
    expect(isFoldExpanded('m|p0')).toBe(true)

    const completed = running.map((part) => ({ ...part, state: { status: 'success' } }))
    expect(buildRenderBlocks(completed, { messageId: 'm' })[0]).toMatchObject({ hasRunning: false })
    expect(isFoldExpanded('m|p0')).toBe(true)
  })

  it('用户折叠运行中 fold 后，完成保持折叠，再点后保持 user-open', () => {
    const running = [
      toolPart('p0', 'read', { state: { status: 'running' } }),
      toolPart('p1', 'bash', { state: { status: 'running' } }),
    ]
    buildRenderBlocks(running, { messageId: 'm' })
    toggleFold('m|p0')
    expect(isFoldExpanded('m|p0')).toBe(false)

    buildRenderBlocks(running.map((part) => ({ ...part, state: { status: 'success' } })), { messageId: 'm' })
    expect(isFoldExpanded('m|p0')).toBe(false)
    toggleFold('m|p0')
    expect(isFoldExpanded('m|p0')).toBe(true)
    buildRenderBlocks(running.map((part) => ({ ...part, state: { status: 'success' } })), { messageId: 'm' })
    expect(isFoldExpanded('m|p0')).toBe(true)
  })
})
