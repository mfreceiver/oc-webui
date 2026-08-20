/**
 * src/chat/todoState.ts —— 待办提取纯函数。
 *
 * 从消息列表中提取最新的 todowrite 工具调用的 todos 快照。
 * 用于右栏 ContextTab 的 Todo 卡渲染。
 */
import type { MessageRow } from '../components/chat/ChatMessageList.vue'

export interface TodoItem {
  content: string
  status: string
}

export interface TodoSnapshot {
  items: TodoItem[]
  completed: number
}

/**
 * 从 RenderBlock 中提取原始 part。
 * 支持 tool-run / subagent / reasoning 等含 part 的块类型。
 */
function extractPartsFromRow(row: MessageRow): unknown[] {
  const parts: unknown[] = []
  for (const block of row.blocks) {
    if (block.kind === 'tool-run') {
      parts.push(block.part)
    } else if (block.kind === 'subagent') {
      parts.push(block.part)
    } else if (block.kind === 'reasoning') {
      parts.push(block.part)
    }
  }
  return parts
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * 倒序扫描消息（新→旧），每条内倒序扫描 parts，找到第一个
 * type==='tool' && tool==='todowrite' 的 part，读取 state.input.todos。
 *
 * 类型守卫：
 * - 非数组/条目非对象/content 非 string → 跳过该条目
 * - status 只认 'completed'（计入完成数），其余均算未完成
 * - todos 为空数组或缺失 → 返回 null（整卡不渲染）
 * - 找不到任何 todowrite part → null
 */
export function extractLatestTodos(messages: MessageRow[]): TodoSnapshot | null {
  // 倒序扫描消息
  for (let mi = messages.length - 1; mi >= 0; mi--) {
    const row = messages[mi]
    if (row.role !== 'assistant') continue

    const parts = extractPartsFromRow(row)

    // 倒序扫描 parts
    for (let pi = parts.length - 1; pi >= 0; pi--) {
      const part = parts[pi]
      if (!isObject(part)) continue
      if (part['type'] !== 'tool') continue
      if (part['tool'] !== 'todowrite') continue

      const state = part['state']
      if (!isObject(state)) continue
      const input = state['input']
      if (!isObject(input)) continue
      const rawTodos = input['todos']
      if (!Array.isArray(rawTodos)) return null

      if (rawTodos.length === 0) return null

      const items: TodoItem[] = []
      let completed = 0

      for (const raw of rawTodos) {
        if (!isObject(raw)) continue
        const content = raw['content']
        if (typeof content !== 'string') continue
        const status = raw['status']
        if (typeof status !== 'string') continue

        items.push({ content, status })
        if (status === 'completed') completed++
      }

      if (items.length === 0) return null

      return { items, completed }
    }
  }

  return null
}
