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

  it('task → subagent（独立块，不折叠）', () => {
    expect(classifyPart(toolPart('p1', 'task'))).toEqual({ kind: 'subagent' })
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

  it('task 独立 SubAgent 块：打断折叠段（硬分界）', () => {
    const parts = [toolPart('p0', 'read'), toolPart('p1', 'task'), toolPart('p2', 'bash')]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'subagent', 'tool-run'])
  })

  it('task 两侧各 ≥2 可折叠工具：fold | subagent | fold（不进相邻折叠组）', () => {
    const parts = [
      toolPart('p0', 'read'),
      toolPart('p1', 'glob'),
      toolPart('p2', 'task'),
      toolPart('p3', 'bash'),
      toolPart('p4', 'edit'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['fold', 'subagent', 'fold'])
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

/* ---------------------------------------------------------------------------
 * 需求 1：框架注入通知（user text → FrameworkNotice 块；不命中严格回退）。
 * ------------------------------------------------------------------------- */

describe('框架注入通知解析', () => {
  const noticeOpts = { messageId: 'm1', role: 'user' }

  const TASK_XML = [
    '<task id="ses_sub123456" state="completed">',
    '<summary>修好登录 bug</summary>',
    '<task_result>已修复并跑通 3 个用例，详见 `tests/login.spec.ts`。</task_result>',
    '</task>',
  ].join('\n')

  it('task XML 完整：id/state/summary/task_result 全提取，body=task_result', () => {
    const blocks = buildRenderBlocks([textPart('p0', TASK_XML)], noticeOpts)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({
      kind: 'framework-notice',
      noticeKind: 'task',
      refId: 'ses_sub123456',
      state: 'completed',
      title: '修好登录 bug',
      subtitle: '已修复并跑通 3 个用例，详见 `tests/login.spec.ts`。',
      body: '已修复并跑通 3 个用例，详见 `tests/login.spec.ts`。',
    })
  })

  it('task XML 缺 task_result：body 回退 summary，subtitle=summary 首行', () => {
    const xml = '<task id="ses_a" state="completed"><summary>只有摘要</summary></task>'
    const blocks = buildRenderBlocks([textPart('p0', xml)], noticeOpts)
    expect(blocks[0]).toMatchObject({
      kind: 'framework-notice',
      noticeKind: 'task',
      body: '只有摘要',
      subtitle: '只有摘要',
      title: '只有摘要',
    })
  })

  it('task XML 缺 summary：title 回退「任务完成」，body=task_result', () => {
    const xml = '<task id="ses_b" state="completed"><task_result>结果正文</task_result></task>'
    const blocks = buildRenderBlocks([textPart('p0', xml)], noticeOpts)
    expect(blocks[0]).toMatchObject({
      kind: 'framework-notice',
      title: '任务完成',
      body: '结果正文',
      subtitle: '结果正文',
    })
  })

  it('notify 首行单行（无正文）：body 空、refId=from、ts 提取', () => {
    const text = '[session_notify v=1 from=ses_src789 ts=2026-08-20T10:00:00Z]'
    const blocks = buildRenderBlocks([textPart('p0', text)], noticeOpts)
    expect(blocks[0]).toMatchObject({
      kind: 'framework-notice',
      noticeKind: 'notify',
      refId: 'ses_src789',
      ts: '2026-08-20T10:00:00Z',
      title: '跨会话通知',
      subtitle: '',
      body: '',
    })
  })

  it('notify 多行正文：body=首行后全部（trim），subtitle=首非空行截 80 字符', () => {
    const text = [
      '[session_notify v=1 from=ses_src789 ts=2026-08-20T10:00:00Z]',
      '',
      '第一行正文 **加粗**',
      '第二行正文',
    ].join('\n')
    const blocks = buildRenderBlocks([textPart('p0', text)], noticeOpts)
    expect(blocks[0]).toMatchObject({
      noticeKind: 'notify',
      subtitle: '第一行正文 **加粗**',
      body: '第一行正文 **加粗**\n第二行正文',
    })
  })

  it('subtitle 超 80 字符截断（80 字 + 省略号）', () => {
    const long = 'x'.repeat(100)
    const xml = `<task id="ses_c" state="completed"><summary>s</summary><task_result>${long}</task_result></task>`
    const blocks = buildRenderBlocks([textPart('p0', xml)], noticeOpts)
    const notice = blocks[0]
    if (notice!.kind !== 'framework-notice') throw new Error('expected framework-notice')
    expect(notice.subtitle).toBe(`${'x'.repeat(80)}…`)
    expect(notice.body).toBe(long)
  })

  it('非框架 user 文本严格回退 conversation（普通文本 / 未闭合 XML / from 非 ses_）', () => {
    const cases = [
      '普通用户输入',
      '<task id="ses_x" state="completed"><summary>截断', // 未闭合
      '<task state="completed"><summary>缺 id</summary></task>', // 缺 id 属性
      '[session_notify v=1 from=not_ses ts=x]', // from 非 ses_*
      '正文里出现 <task id="ses_y" state="completed"></task> 不在开头', // 非开头
    ]
    for (const text of cases) {
      const blocks = buildRenderBlocks([textPart('p0', text)], noticeOpts)
      expect(blocks[0]).toMatchObject({ kind: 'conversation', placeholder: false })
    }
  })

  it('role 门控：assistant / 未传 role 的同形 XML 保持 conversation（零回归）', () => {
    for (const opts of [{ messageId: 'm1', role: 'assistant' }, { messageId: 'm1' }]) {
      const blocks = buildRenderBlocks([textPart('p0', TASK_XML)], opts)
      expect(blocks[0]).toMatchObject({ kind: 'conversation' })
    }
  })

  it('通知块是硬缝：打断相邻工具折叠段', () => {
    const parts = [
      toolPart('p0', 'read'),
      toolPart('p1', 'bash'),
      textPart('p2', '[session_notify v=1 from=ses_z ts=t]'),
      toolPart('p3', 'read'),
      toolPart('p4', 'glob'),
    ]
    const blocks = buildRenderBlocks(parts, noticeOpts)
    expect(blocks.map((b) => b.kind)).toEqual(['fold', 'framework-notice', 'fold'])
  })
})

/* ---------------------------------------------------------------------------
 * 需求 2：task tool part → SubAgent 块字段（agentName/sessionId/running）。
 * ------------------------------------------------------------------------- */

describe('SubAgent 字段提取', () => {
  function taskTool(extra: Record<string, unknown> = {}): RawPart {
    return toolPart('p0', 'task', extra)
  }

  it('sessionId：metadata.sessionId（camelCase）优先于 sessionID', () => {
    const part = taskTool({
      state: { status: 'success', metadata: { sessionId: 'ses_camel', sessionID: 'ses_upper' } },
    })
    expect(buildRenderBlocks([part], { messageId: 'm1' })[0]).toMatchObject({
      kind: 'subagent',
      sessionId: 'ses_camel',
    })
  })

  it('sessionId：仅 sessionID（snake 形）也可提取', () => {
    const part = taskTool({
      state: { status: 'success', metadata: { sessionID: 'ses_upper' } },
    })
    expect(buildRenderBlocks([part], { messageId: 'm1' })[0]).toMatchObject({
      sessionId: 'ses_upper',
    })
  })

  it('sessionId fallback：output XML `<task id=...>` 提取；两者都有 metadata 优先', () => {
    const outputOnly = taskTool({
      state: { status: 'success', output: '<task id="ses_from_output" state="completed"><summary>s</summary></task>' },
    })
    expect(buildRenderBlocks([outputOnly], { messageId: 'm1' })[0]).toMatchObject({
      sessionId: 'ses_from_output',
    })
    const both = taskTool({
      state: {
        status: 'success',
        metadata: { sessionId: 'ses_meta' },
        output: '<task id="ses_output" state="completed"></task>',
      },
    })
    expect(buildRenderBlocks([both], { messageId: 'm1' })[0]).toMatchObject({
      sessionId: 'ses_meta',
    })
  })

  it('无 sessionId（metadata/output 均缺）：sessionId=null，卡仍产出', () => {
    const part = taskTool({ state: { status: 'success' } })
    expect(buildRenderBlocks([part], { messageId: 'm1' })[0]).toMatchObject({
      kind: 'subagent',
      sessionId: null,
    })
  })

  it('agentName：input.subagent_type 优先于 input.agent；description 透传', () => {
    const both = taskTool({
      state: { status: 'success', input: { subagent_type: 'fixer', agent: 'generic', description: '修 bug' } },
    })
    expect(buildRenderBlocks([both], { messageId: 'm1' })[0]).toMatchObject({
      agentName: 'fixer',
      description: '修 bug',
    })
    const agentOnly = taskTool({
      state: { status: 'success', input: { agent: 'generic' } },
    })
    expect(buildRenderBlocks([agentOnly], { messageId: 'm1' })[0]).toMatchObject({
      agentName: 'generic',
      description: null,
    })
  })

  it('running：state.status === "running" → running=true；success → false', () => {
    const running = taskTool({ state: { status: 'running', input: { subagent_type: 'x' } } })
    expect(buildRenderBlocks([running], { messageId: 'm1' })[0]).toMatchObject({ running: true })
    const done = taskTool({ state: { status: 'success', input: { subagent_type: 'x' } } })
    expect(buildRenderBlocks([done], { messageId: 'm1' })[0]).toMatchObject({ running: false })
  })
})
