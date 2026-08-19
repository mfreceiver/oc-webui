// useSessionFiles（redesign §4.1）：「会话引用过的文件」聚合——slimapi 没有目录
// 列举 API，FilesTab 的数据源只能是对当前会话 messages 的 computed 扫描。
//
// 聚合来源（§4.1，去重、按最近引用排序）：
//  ① tool part 的 state.input 白名单字段 path/filePath/file_path
//     （PartCards 同款安全投影：逐层 isRecord 守卫，白名单外字段一律不读）；
//  ② patch part 的 files[].path；
//  ③ expandRefs（message 级 info.expandRefs + part 级 expandRefs）中 href 指向
//     /slimapi/file/content?...path= 的（parseFileContentHref 反解，与正文链接
//     点击同一解析器，安全性同规）；
//  ④ diff 展开结果路径（DiffTab 经 useRightPane.diffFilePaths 共享）。
//
// R3 防御：畸形 part（null / 非对象 state / 非字符串 path / 异常 getter）一律
// 跳过，绝不让文件列表崩溃；收集过程 per-part try/catch 兜底。
import { computed, type ComputedRef, type Ref } from 'vue'
import { parseFileContentHref } from '../api/endpoints'
import type { MessageSkeleton } from '../api/protocol'
import { useRightPane } from './useRightPane'

export interface SessionFileEntry {
  /** 目录内相对路径（与 getFileContent 的 path 参数同形）。 */
  path: string
  /**
   * 最近一次引用的消息下标（越大越近）；仅出现于 diff 展开结果（来源④）的
   * 路径记为 Infinity——「刚在 Diff tab 展开过」视为最近引用，排在最前。
   */
  lastIndex: number
}

/** state.input 白名单（与 PartCards 投影同集）。 */
const INPUT_PATH_KEYS = ['path', 'filePath', 'file_path'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mark(acc: Map<string, number>, path: string, index: number): void {
  const prev = acc.get(path)
  if (prev === undefined || index > prev) acc.set(path, index)
}

/** 来源③：expandRefs href 反解（href 非 file/content 链接 → 跳过）。 */
function collectExpandRefs(refs: unknown, index: number, acc: Map<string, number>): void {
  if (!Array.isArray(refs)) return
  for (const item of refs) {
    if (!isRecord(item)) continue
    const href = item['href']
    if (typeof href !== 'string' || href === '') continue
    let parsed: { directory: string; path: string } | null = null
    try {
      parsed = parseFileContentHref(href)
    } catch {
      parsed = null
    }
    if (parsed !== null) mark(acc, parsed.path, index)
  }
}

/** 来源①②③（part 级）。任何畸形形态 → 静默跳过（R3）。 */
function collectPart(part: unknown, index: number, acc: Map<string, number>): void {
  try {
    if (!isRecord(part)) return
    const state = part['state']
    if (isRecord(state)) {
      const input = state['input']
      if (isRecord(input)) {
        for (const key of INPUT_PATH_KEYS) {
          const value = input[key]
          if (typeof value === 'string' && value !== '') mark(acc, value, index)
        }
      }
    }
    const files = part['files']
    if (Array.isArray(files)) {
      for (const file of files) {
        if (!isRecord(file)) continue
        const path = file['path']
        if (typeof path === 'string' && path !== '') mark(acc, path, index)
      }
    }
    collectExpandRefs(part['expandRefs'], index, acc)
  } catch {
    // 异常 getter / Proxy 等 hostile 对象：跳过该 part，不影响其余收集。
  }
}

/**
 * 纯函数收集核心（导出供单测——不依赖 Vue 响应式）。
 * messages 允许任何运行时形态（防御层）；diffPaths 为来源④。
 */
export function collectSessionFiles(
  messages: unknown,
  diffPaths: readonly string[] = [],
): SessionFileEntry[] {
  const acc = new Map<string, number>()
  if (Array.isArray(messages)) {
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]
      try {
        if (!isRecord(message)) continue
        const info = message['info']
        if (isRecord(info)) collectExpandRefs(info['expandRefs'], index, acc)
        const parts = message['parts']
        if (Array.isArray(parts)) {
          for (const part of parts) collectPart(part, index, acc)
        }
      } catch {
        // 单条消息畸形不影响整体（R3）。
      }
    }
  }
  for (const path of diffPaths) {
    if (typeof path === 'string' && path !== '' && !acc.has(path)) {
      acc.set(path, Infinity)
    }
  }
  return [...acc.entries()]
    .map(([path, lastIndex]) => ({ path, lastIndex }))
    .sort((a, b) => (b.lastIndex - a.lastIndex) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * FilesTab 数据源 composable。messages 为当前会话消息流（ChatView 经
 * MainShell 透传的 useMessages.messages）；返回去重 + 最近引用排序的列表。
 */
export function useSessionFiles(messages: Ref<MessageSkeleton[]>): {
  files: ComputedRef<SessionFileEntry[]>
} {
  const { diffFilePaths } = useRightPane()
  const files = computed(() => collectSessionFiles(messages.value, diffFilePaths.value))
  return { files }
}
