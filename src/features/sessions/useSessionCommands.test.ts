import { describe, expect, it, vi } from 'vitest'
import { createSessionCommands } from './useSessionCommands'

describe('createSessionCommands', () => {
  it('危险命令先进入确认态，取消时零写请求', async () => {
    const remove = vi.fn()
    const commands = createSessionCommands({ deleteSession: remove })
    commands.request({ kind: 'delete', sessionID: 's1', directory: '/repo', title: 'Session' })
    expect(commands.confirmation.value?.kind).toBe('delete')
    commands.cancel()
    await commands.confirm()
    expect(remove).not.toHaveBeenCalled()
  })

  it('子树 abort 在确认后逐个中止并返回部分失败计数', async () => {
    const abort = vi.fn(async (id: string) => { if (id === 'c2') throw new Error('fail') })
    const collect = vi.fn().mockResolvedValue({ ids: ['root', 'c1', 'c2'], failedParentIds: [] })
    const commands = createSessionCommands({ abortSession: abort, collectSubtree: collect })
    await commands.requestAbortSubtree('root', '/repo', 'Root')
    const result = await commands.confirm()
    expect(abort).toHaveBeenCalledTimes(3)
    expect(result).toEqual({ succeeded: 2, failed: 1, total: 3 })
  })

  it.each(['archive', 'delete'] as const)('%s 确认流覆盖完整会话子树', async (kind) => {
    const archive = vi.fn().mockResolvedValue(undefined)
    const remove = vi.fn().mockResolvedValue(undefined)
    const collect = vi.fn().mockResolvedValue({ ids: ['root', 'child'], failedParentIds: [] })
    const commands = createSessionCommands({ archiveSession: archive, deleteSession: remove, collectSubtree: collect })

    await commands.requestSubtree(kind, 'root', '/repo', 'Root')
    expect(commands.confirmation.value?.ids).toEqual(['root', 'child'])
    await commands.confirm()

    expect(collect).toHaveBeenCalledWith('root', '/repo')
    expect(kind === 'archive' ? archive : remove).toHaveBeenCalledTimes(2)
  })

  it('fork 解码新会话 ID 后导航到同目录新会话', async () => {
    const navigateToSession = vi.fn().mockResolvedValue(undefined)
    const forkSession = vi.fn().mockResolvedValue({ id: 'forked' })
    const commands = createSessionCommands({ forkSession, navigateToSession })

    await commands.fork('source', '/repo', 'm1')

    expect(forkSession).toHaveBeenCalledWith('source', { messageID: 'm1' }, { directory: '/repo' })
    expect(navigateToSession).toHaveBeenCalledWith('forked', '/repo')
  })
})
