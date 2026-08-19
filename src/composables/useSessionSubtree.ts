import { getChildren } from '../api/endpoints'
import type { ModeInfo } from '../api/endpoints'

export interface SessionSubtreeResult {
  ids: string[]
  /** 获取失败的父会话；其余已发现分支仍会继续遍历。 */
  failedParentIds: string[]
}

export interface SessionSubtreeOptions {
  concurrency?: number
}

export interface UseSessionSubtreeReturn {
  collect(rootId: string, directory: string, mode?: ModeInfo): Promise<SessionSubtreeResult>
}

/**
 * 按层 BFS 获取完整子树。每层分批执行，既保持父层先于子层，也限制同时在途请求数。
 * 单个分支失败不会阻断其余分支；调用方可据 failedParentIds 给出部分结果提示。
 */
export function useSessionSubtree(options: SessionSubtreeOptions = {}): UseSessionSubtreeReturn {
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 4))

  async function collect(
    rootId: string,
    directory: string,
    mode?: ModeInfo,
  ): Promise<SessionSubtreeResult> {
    if (rootId === '') throw new TypeError('useSessionSubtree.collect: rootId 不得为空')
    if (directory === '') throw new TypeError('useSessionSubtree.collect: directory 不得为空')

    const ids = [rootId]
    const seen = new Set(ids)
    const failedParentIds: string[] = []
    let level = [rootId]

    while (level.length > 0) {
      const nextLevel: string[] = []
      for (let offset = 0; offset < level.length; offset += concurrency) {
        const parents = level.slice(offset, offset + concurrency)
        const results = await Promise.allSettled(
          parents.map((sid) => getChildren(sid, directory, mode)),
        )
        results.forEach((result, index) => {
          if (result.status === 'rejected') {
            failedParentIds.push(parents[index])
            return
          }
          for (const child of result.value) {
            if (seen.has(child.id)) continue
            seen.add(child.id)
            ids.push(child.id)
            nextLevel.push(child.id)
          }
        })
      }
      level = nextLevel
    }

    return { ids, failedParentIds }
  }

  return { collect }
}
