import { describe, expect, it } from 'vitest'
import { extractLatestTodos, type TodoSnapshot } from './todoState'
import type { MessageRow } from '../components/chat/ChatMessageList.vue'

function rawPart(type: string, tool: string, todos: unknown): unknown {
  return {
    type,
    tool,
    state: {
      input: { todos },
    },
  }
}

function toolRunPart(tool: string, todos: unknown) {
  return {
    kind: 'tool-run' as const,
    key: 't0',
    part: rawPart('tool', tool, todos),
    category: 'CONTROL' as const,
  }
}

function messageRow(role: string, blocks: unknown[]): MessageRow {
  return {
    key: 'msg-1',
    id: 'msg-1',
    role,
    time: '1 分钟前',
    clock: '12:00',
    agent: null,
    providerID: null,
    model: null,
    tokens: null,
    blocks: blocks as MessageRow['blocks'],
    expandRefs: [],
  }
}

describe('extractLatestTodos', () => {
  it('从最新 assistant 消息中提取 todowrite 的 todos', () => {
    const rows: MessageRow[] = [
      messageRow('user', []),
      messageRow('assistant', [
        toolRunPart('todowrite', [
          { content: '任务 A', status: 'completed' },
          { content: '任务 B', status: 'pending' },
        ]),
      ]),
    ]
    const result = extractLatestTodos(rows)
    expect(result).toEqual<TodoSnapshot>({
      items: [
        { content: '任务 A', status: 'completed' },
        { content: '任务 B', status: 'pending' },
      ],
      completed: 1,
    })
  })

  it('多消息时取最新（靠后的）assistant 消息', () => {
    const rows: MessageRow[] = [
      messageRow('assistant', [
        toolRunPart('todowrite', [
          { content: '旧任务', status: 'completed' },
        ]),
      ]),
      messageRow('assistant', [
        toolRunPart('todowrite', [
          { content: '新任务', status: 'pending' },
        ]),
      ]),
    ]
    const result = extractLatestTodos(rows)
    expect(result!.items[0].content).toBe('新任务')
  })

  it('同消息多 part 取最后一个 todowrite part', () => {
    const rows: MessageRow[] = [
      messageRow('assistant', [
        toolRunPart('todowrite', [
          { content: '第一组', status: 'completed' },
        ]),
        toolRunPart('todowrite', [
          { content: '第二组', status: 'pending' },
        ]),
      ]),
    ]
    const result = extractLatestTodos(rows)
    expect(result!.items[0].content).toBe('第二组')
  })

  it('todos 为空数组时返回 null', () => {
    const rows: MessageRow[] = [
      messageRow('assistant', [
        toolRunPart('todowrite', []),
      ]),
    ]
    expect(extractLatestTodos(rows)).toBeNull()
  })

  it('损坏条目（content 非 string）跳过', () => {
    const rows: MessageRow[] = [
      messageRow('assistant', [
        toolRunPart('todowrite', [
          { content: '有效', status: 'completed' },
          { content: 123, status: 'pending' },
          { content: null, status: 'pending' },
        ]),
      ]),
    ]
    const result = extractLatestTodos(rows)
    expect(result).toEqual<TodoSnapshot>({
      items: [{ content: '有效', status: 'completed' }],
      completed: 1,
    })
  })

  it('损坏条目（status 非 string）跳过', () => {
    const rows: MessageRow[] = [
      messageRow('assistant', [
        toolRunPart('todowrite', [
          { content: '有效', status: 'completed' },
          { content: '损坏状态', status: null },
          { content: '缺失状态' },
        ]),
      ]),
    ]
    const result = extractLatestTodos(rows)
    expect(result).toEqual<TodoSnapshot>({
      items: [{ content: '有效', status: 'completed' }],
      completed: 1,
    })
  })

  it('completed 计数只认 "completed"', () => {
    const rows: MessageRow[] = [
      messageRow('assistant', [
        toolRunPart('todowrite', [
          { content: 'a', status: 'completed' },
          { content: 'b', status: 'in_progress' },
          { content: 'c', status: 'pending' },
          { content: 'd', status: 'cancelled' },
          { content: 'e', status: 'unknown' },
        ]),
      ]),
    ]
    const result = extractLatestTodos(rows)
    expect(result!.completed).toBe(1)
    expect(result!.items).toHaveLength(5)
  })

  it('无 todowrite part 时返回 null', () => {
    const rows: MessageRow[] = [
      messageRow('assistant', [
        toolRunPart('bash', null),
        toolRunPart('read', null),
      ]),
    ]
    expect(extractLatestTodos(rows)).toBeNull()
  })

  it('空消息列表返回 null', () => {
    expect(extractLatestTodos([])).toBeNull()
  })

  it('todos 缺失时返回 null', () => {
    const part: unknown = {
      type: 'tool',
      tool: 'todowrite',
      state: { input: {} },
    }
    const rows: MessageRow[] = [
      messageRow('assistant', [
        { kind: 'tool-run' as const, key: 't0', part, category: 'CONTROL' as const },
      ]),
    ]
    expect(extractLatestTodos(rows)).toBeNull()
  })
})
