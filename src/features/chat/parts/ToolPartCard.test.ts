import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { ToolUiPart } from '../../../state/blocks'
import ToolPartCard from './ToolPartCard.vue'

function toolPart(toolCategory: ToolUiPart['toolCategory'], toolName: string, state: ToolUiPart['state']): ToolUiPart {
  return { id: `p-${toolName}`, messageID: 'm1', phase: 'settled', kind: 'tool', toolName, toolCategory, state }
}

describe('ToolPartCard', () => {
  it('reports user expansion so recovery can revalidate its message', async () => {
    const wrapper = mount(ToolPartCard, {
      props: {
        part: { id: 'p1', messageID: 'm1', phase: 'settled', kind: 'tool', toolName: 'read', toolCategory: 'read', state: null },
      },
    })

    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('update:expanded')).toEqual([[true]])
  })

  it('summarizes read tools by path and renders structured output details', async () => {
    const wrapper = mount(ToolPartCard, { props: { part: toolPart('read', 'read', {
      status: 'completed', input: { path: '/repo/src/main.ts' }, metadata: { lineCount: 42 }, output: 'file contents',
    }) } })

    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('/repo/src/main.ts')
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('42 lines')
    await wrapper.get('button').trigger('click')
    expect(wrapper.get('[data-testid="tool-detail-output"]').text()).toBe('file contents')
  })

  it('summarizes search tools by pattern and hit count', () => {
    const wrapper = mount(ToolPartCard, { props: { part: toolPart('search', 'grep', {
      status: 'completed', input: { pattern: 'needle', path: 'src' }, metadata: { matches: 3 }, output: 'three matches',
    }) } })

    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('needle · 3 hits')
  })

  it('summarizes edits by path and diff stats and lists changed files', async () => {
    const wrapper = mount(ToolPartCard, { props: { part: toolPart('edit', 'edit', {
      status: 'completed', input: { path: 'src/main.ts' },
      metadata: { diffStats: { additions: 4, deletions: 2, files: 1 }, files: [{ path: 'src/main.ts', additions: 4, deletions: 2 }] },
    }) } })

    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('src/main.ts · +4 -2')
    await wrapper.get('button').trigger('click')
    expect(wrapper.get('[data-testid="tool-detail-files"]').text()).toContain('src/main.ts')
  })

  it('summarizes writes by path and written size', () => {
    const wrapper = mount(ToolPartCard, { props: { part: toolPart('write', 'write', {
      status: 'completed', input: { filePath: 'notes.md', content: 'hello' }, metadata: { bytesWritten: 120 },
    }) } })

    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('notes.md · 120 bytes')
  })

  it('shows execute command, exit code, real error state, duration, and structured stderr', async () => {
    const wrapper = mount(ToolPartCard, { props: { part: toolPart('execute', 'bash', {
      status: 'failed', input: { command: 'pnpm test\nignored second line' },
      metadata: { exitCode: 1, duration_ms: 1500 }, error: 'test failed', output: 'stderr body',
    }) } })

    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('pnpm test · exit 1')
    expect(wrapper.get('[data-testid="tool-card-status"]').classes()).toContain('tool-card__status--error')
    expect(wrapper.get('[data-testid="tool-card-meta"]').text()).toBe('1.5s')
    await wrapper.get('button').trigger('click')
    expect(wrapper.get('[data-testid="tool-detail-error"]').text()).toBe('test failed')
    expect(wrapper.get('[data-testid="tool-detail-output"]').text()).toBe('stderr body')
  })

  it('derives elapsed time from the canonical tool time range', () => {
    const wrapper = mount(ToolPartCard, { props: { part: toolPart('execute', 'bash', {
      status: 'completed', input: { command: 'pnpm test' }, time: { start: 1_000, end: 2_250 },
    }) } })

    expect(wrapper.get('[data-testid="tool-card-meta"]').text()).toBe('1.3s')
  })

  it('summarizes delegate tools by agent and description', () => {
    const part = toolPart('delegate', 'delegate', {
      status: 'running', input: { agent: 'reviewer', description: 'Audit timeline behavior' },
    })
    part.phase = 'live'
    const wrapper = mount(ToolPartCard, { props: { part } })

    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('reviewer · Audit timeline behavior')
    expect(wrapper.get('[data-testid="tool-card-status"]').classes()).toContain('tool-card__status--running')
  })

  it('renders todowrite as a semantic count and structured todo rows', async () => {
    const wrapper = mount(ToolPartCard, { props: { part: toolPart('other', 'todowrite', {
      status: 'completed', input: { todos: [
        { content: 'Audit timeline', status: 'completed' },
        { content: 'Restore cards', status: 'in_progress' },
      ] },
    }) } })

    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('2 todos')
    await wrapper.get('button').trigger('click')
    expect(wrapper.get('[data-testid="tool-detail-todos"]').text()).toContain('Audit timeline')
    expect(wrapper.get('[data-testid="tool-detail-todos"]').text()).toContain('in_progress')
  })

  it('uses the primary other-tool field without dumping the raw state object', async () => {
    const wrapper = mount(ToolPartCard, { props: { part: toolPart('other', 'cancel_task', {
      status: 'completed', input: { taskID: 'task-123', reason: 'superseded' }, output: 'cancelled', secret: 'do-not-dump',
    }) } })

    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('task-123')
    await wrapper.get('button').trigger('click')
    expect(wrapper.text()).not.toContain('do-not-dump')
    expect(wrapper.get('[data-testid="tool-detail-output"]').text()).toBe('cancelled')
  })
})
