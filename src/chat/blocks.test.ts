/**
 * blocks.ts 纯函数测试（M4B §3 出口标准：grouper 100% 单测）。
 * 边界：空 parts / 全 tool / 硬缝（text、reasoning、placeholder）/ text 夹缝 /
 * 单 tool / 占位 part（含无 type 形态——rev BLOCKER-1）/ question 隐藏不打断 /
 * task 独立 / 无 id 不折叠 / 框架通知 / subagent 字段提取。
 *
 * Lane F2：移除分组后，连续 tool 各自独立 ToolRun。
 */
import { describe, expect, it } from 'vitest'
import {
  buildRenderBlocks,
  classifyPart,
  parseFrameworkNoticeText,
  userTextOf,
  type RawPart,
} from './blocks'
import type { MessageSkeleton } from '../api/protocol'

function skeletonOf(parts: RawPart[]): MessageSkeleton {
  return { info: { id: 'm1', role: 'user' }, parts } as MessageSkeleton
}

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
  it('read/glob/grep → READS', () => {
    for (const tool of ['read', 'glob', 'grep']) {
      expect(classifyPart(toolPart('p1', tool))).toEqual({
        kind: 'tool',
        category: 'READS',
      })
    }
  })

  it('write/edit → EDITS', () => {
    for (const tool of ['write', 'edit']) {
      expect(classifyPart(toolPart('p1', tool))).toEqual({
        kind: 'tool',
        category: 'EDITS',
      })
    }
  })

  it('bash → SHELL；todowrite → CONTROL', () => {
    expect(classifyPart(toolPart('p1', 'bash'))).toEqual({
      kind: 'tool',
      category: 'SHELL',
    })
    expect(classifyPart(toolPart('p1', 'todowrite'))).toEqual({
      kind: 'tool',
      category: 'CONTROL',
    })
  })

  it('task → subagent（独立块）', () => {
    expect(classifyPart(toolPart('p1', 'task'))).toEqual({ kind: 'subagent' })
  })

  it('未知工具 → OTHER', () => {
    expect(classifyPart(toolPart('p1', 'mystery_tool'))).toEqual({
      kind: 'tool',
      category: 'OTHER',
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

  it('reasoning → Reasoning；patch → EDITS；step 边界隐藏；其余 type → Tag', () => {
    expect(classifyPart(reasoningPart('p1', '想'))).toEqual({ kind: 'reasoning' })
    expect(classifyPart({ id: 'p1', type: 'patch', files: [] })).toEqual({
      kind: 'tool',
      category: 'EDITS',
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

  it('单个 tool → 独立 ToolRun', () => {
    const blocks = buildRenderBlocks([toolPart('p0', 'read')], opts)
    expect(blocks).toEqual([
      { kind: 'tool-run', key: 'tool-0', part: toolPart('p0', 'read'), category: 'READS', cardKey: 'msg_1|p0' },
    ])
  })

  it('连续 tool ≥2 → 各自独立 ToolRun（Lane F2：无折叠分组）', () => {
    const parts = [
      toolPart('p0', 'read'),
      toolPart('p1', 'bash'),
      toolPart('p2', 'read'),
      toolPart('p3', 'todowrite'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'tool-run', 'tool-run', 'tool-run'])
  })

  it('tool 保留 omitted state.output ref，供 ToolCardShell 消费', () => {
    const ref = { category: 'part_state_output', messageID: 'msg_1', partID: 'p1', href: '/expand/output' }
    const blocks = buildRenderBlocks([
      toolPart('p0', 'read'),
      toolPart('p1', 'bash', { state: { status: 'success', output: null }, expandRefs: [ref] }),
    ], opts)
    expect(blocks[1]?.kind).toBe('tool-run')
    if (blocks[1]?.kind !== 'tool-run') return
    expect(blocks[1].part).toMatchObject({ state: { output: null }, expandRefs: [ref] })
  })

  it('text 硬缝：顺序保持', () => {
    const parts = [
      toolPart('p0', 'read'),
      textPart('p1', '中间说明'),
      toolPart('p2', 'bash'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'conversation', 'tool-run'])
  })

  it('reasoning 硬缝：顺序保持', () => {
    const parts = [
      toolPart('p0', 'read'),
      reasoningPart('p1', '先想想'),
      toolPart('p2', 'bash'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'reasoning', 'tool-run'])
  })

  it('question 隐藏不生成块', () => {
    const parts = [
      toolPart('p0', 'read'),
      toolPart('p1', 'question'),
      { id: 'pq', type: 'question' },
      toolPart('p2', 'bash'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'tool-run'])
  })

  it('task 独立 SubAgent 块', () => {
    const parts = [toolPart('p0', 'read'), toolPart('p1', 'task'), toolPart('p2', 'bash')]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'subagent', 'tool-run'])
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
    expect(blocks[0]!.kind).not.toBe('tag')
  })

  it('placeholder 按 ID 前缀先于 type 判定：顺序保持', () => {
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

  it('step-start/step-finish 不渲染也不产生块', () => {
    const parts = [
      toolPart('p0', 'read'),
      { id: 'p1', type: 'step-start' },
      { id: 'p2', type: 'step-finish' },
      toolPart('p3', 'bash'),
    ]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'tool-run'])
  })

  it('part 缺 id → 平铺独立 ToolRun（无折叠分组行为已移除）', () => {
    const parts = [toolPart('', 'read'), toolPart('', 'bash')]
    const blocks = buildRenderBlocks(parts, opts)
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'tool-run'])
  })

  it('messageId=null → 全部平铺 ToolRun', () => {
    const parts = [toolPart('p0', 'read'), toolPart('p1', 'bash'), toolPart('p2', 'edit')]
    const blocks = buildRenderBlocks(parts, { messageId: null })
    expect(blocks.map((b) => b.kind)).toEqual(['tool-run', 'tool-run', 'tool-run'])
  })
})

/* ---------------------------------------------------------------------------
 * 需求 1：框架注入通知（user text → FrameworkNotice 块；不命中严格回退）。
 * ------------------------------------------------------------------------- */

describe('框架注入通知解析', () => {
  const noticeOpts = { messageId: 'm1', role: 'user' }

  it('完整 task 通知 XML → FrameworkNotice(task)', () => {
    const xml = [
      '<task id="t1" state="completed">',
      '<summary>修好登录 bug</summary>',
      '<task_result>已修复并跑通</task_result>',
      '</task>',
    ].join('\n')
    const blocks = buildRenderBlocks([textPart('p0', xml)], noticeOpts)
    expect(blocks[0]).toMatchObject({
      kind: 'framework-notice',
      noticeKind: 'task',
      refId: 't1',
      state: 'completed',
      title: 'task complete',
      subtitle: '修好登录 bug',
      body: '已修复并跑通',
    })
  })

  it('task 通知缺 task_result → body 回退 summary', () => {
    const xml = '<task id="t1" state="completed"><summary>修好登录 bug</summary></task>'
    const blocks = buildRenderBlocks([textPart('p0', xml)], noticeOpts)
    expect(blocks[0]).toMatchObject({ body: '修好登录 bug' })
  })

  it('task 通知缺 summary 和 task_result → 固定英文标题、空副标题和正文', () => {
    const xml = '<task id="t1" state="completed"></task>'
    const blocks = buildRenderBlocks([textPart('p0', xml)], noticeOpts)
    expect(blocks[0]).toMatchObject({
      title: 'task complete',
      subtitle: '',
      body: '',
    })
  })

  it('未闭合 XML（截断）→ 严格回退 Conversation', () => {
    for (const text of ['<task id="t1" state="completed">', '<task id="t1">']) {
      const blocks = buildRenderBlocks([textPart('p0', text)], noticeOpts)
      expect(blocks[0]).toMatchObject({ kind: 'conversation' })
    }
  })

  it('跨会话通知首行 → FrameworkNotice(notify)', () => {
    const notify = [
      '[session_notify v=1 from=ses_src789 ts=2026-08-20T10:00:00Z]',
      '跨会话提醒第一行',
      '第二行',
    ].join('\n')
    const blocks = buildRenderBlocks([textPart('p0', notify)], noticeOpts)
    expect(blocks[0]).toMatchObject({
      kind: 'framework-notice',
      noticeKind: 'notify',
      refId: 'ses_src789',
      ts: '2026-08-20T10:00:00Z',
      title: '跨会话通知',
      subtitle: '跨会话提醒第一行',
    })
    expect(blocks[0]).toMatchObject({ kind: 'framework-notice' })
    if (blocks[0]?.kind !== 'framework-notice') return
    expect(blocks[0].body).toBe('跨会话提醒第一行\n第二行')
  })

  it('框架通知副标题统一截为 50 字并加省略号', () => {
    const summary = '任务摘要'.repeat(14)
    const fields = parseFrameworkNoticeText(
      `<task id="task_1" state="completed"><summary>${summary}</summary></task>`,
    )
    expect(fields?.subtitle).toBe(`${summary.slice(0, 50)}…`)
  })

  it('assistant 角色不触发通知检测（严格回退 Conversation）', () => {
    const xml = '<task id="t1" state="completed"><summary>s</summary></task>'
    const blocks = buildRenderBlocks([textPart('p0', xml)], { messageId: 'm1', role: 'assistant' })
    expect(blocks[0]).toMatchObject({ kind: 'conversation' })
  })

  it('user text 不命中通知模式 → 严格回退 Conversation', () => {
    for (const text of ['普通文本', '<task incomplete', '[session_notify broken']) {
      const blocks = buildRenderBlocks([textPart('p0', text)], noticeOpts)
      expect(blocks[0]).toMatchObject({ kind: 'conversation' })
    }
  })
})

/* ---------------------------------------------------------------------------
 * 需求 2：task tool part → SubAgent 块字段（agentName/sessionId/running/status）。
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

  it('status 字段透传 state.status 原值（Lane F1）', () => {
    const run = taskTool({ state: { status: 'running', input: { subagent_type: 'x' } } })
    expect(buildRenderBlocks([run], { messageId: 'm1' })[0]).toMatchObject({ status: 'running' })
    const ok = taskTool({ state: { status: 'success', input: { subagent_type: 'x' } } })
    expect(buildRenderBlocks([ok], { messageId: 'm1' })[0]).toMatchObject({ status: 'success' })
  })
})

describe('userTextOf（T10 ux-batch-d #13：撤回 preview 源）', () => {
  it('单 text part → 原文', () => {
    expect(userTextOf(skeletonOf([textPart('p0', '你好，世界')]))).toBe('你好，世界')
  })

  it('多 part 取首个 text part（跳过非 text）', () => {
    const parts: RawPart[] = [
      { id: 'p0', type: 'image', url: 'x' } as RawPart,
      textPart('p1', '第一条'),
      textPart('p2', '第二条'),
    ]
    expect(userTextOf(skeletonOf(parts))).toBe('第一条')
  })

  it('无 text part / parts 缺失 → 空串', () => {
    expect(userTextOf(skeletonOf([{ id: 'p0', type: 'image', url: 'x' } as RawPart]))).toBe('')
    expect(userTextOf({ info: { id: 'm1', role: 'user' } } as MessageSkeleton)).toBe('')
  })
})
