/**
 * useCatalogs 测试：mock @/api/endpoints 的 getAgents/getCommands
 * （并行 api lane 未合并——运行时由 vi.mock 提供，见简报）。
 * 覆盖：惰性（创建不拉取/load 才拉取）、同目录幂等 + refresh 强制、
 * 目录切换重拉（含未 load 前不跟随）、代次守卫（旧响应丢弃）、
 * 失败不缓存（可重试；旧数据保留）、在途去重。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { getAgents, getCommands } from '../api/endpoints'
import type { AgentEntry, CommandEntry } from '../api/protocol'
import { useCatalogs } from './useCatalogs'

vi.mock('../api/endpoints', () => ({
  getAgents: vi.fn(),
  getCommands: vi.fn(),
}))

const AGENTS_A: AgentEntry[] = [
  { name: 'build', mode: 'subagent', native: true, description: '构建代理' },
  { name: 'ghost', hidden: true },
]
const AGENTS_B: AgentEntry[] = [{ name: 'plan' }]
const COMMANDS: CommandEntry[] = [
  { name: 'task.init', description: '初始化任务', hints: [{ type: 'mcp' }] },
]

beforeEach(() => {
  vi.mocked(getAgents).mockReset().mockResolvedValue(AGENTS_A)
  vi.mocked(getCommands).mockReset().mockResolvedValue(COMMANDS)
})

describe('useCatalogs', () => {
  it('惰性：创建 composable 不拉取；首次 load() 才拉取并落地', async () => {
    const dir = ref('/work')
    const c = useCatalogs(dir)
    expect(getAgents).not.toHaveBeenCalled()
    expect(getCommands).not.toHaveBeenCalled()
    expect(c.loaded.value).toBe(false)

    await c.load()
    expect(getAgents).toHaveBeenCalledWith('/work')
    expect(getCommands).toHaveBeenCalledWith('/work')
    expect(c.agents.value).toStrictEqual(AGENTS_A)
    expect(c.commands.value).toStrictEqual(COMMANDS)
    expect(c.loaded.value).toBe(true)
    expect(c.loading.value).toBe(false)
    expect(c.error.value).toBeNull()
  })

  it('同目录 load() 幂等（已落地不重拉）；refresh() 强制重拉', async () => {
    const c = useCatalogs(ref('/work'))
    await c.load()
    await c.load() // 已落地 → 幂等跳过
    expect(getAgents).toHaveBeenCalledTimes(1)

    vi.mocked(getAgents).mockResolvedValue(AGENTS_B)
    await c.refresh()
    expect(getAgents).toHaveBeenCalledTimes(2)
    expect(c.agents.value).toStrictEqual(AGENTS_B)
  })

  it('目录切换重拉（新目录传参）；未 load 前切目录不抢先拉取', async () => {
    const dir = ref('/work')
    const c = useCatalogs(dir)
    // 未 load：目录变化不触发拉取（惰性优先）。
    dir.value = '/other'
    await nextTick()
    expect(getAgents).not.toHaveBeenCalled()

    dir.value = '/work'
    await nextTick()
    await c.load()
    expect(getAgents).toHaveBeenLastCalledWith('/work')

    dir.value = '/repo2'
    await nextTick()
    expect(getAgents).toHaveBeenLastCalledWith('/repo2')
    await vi.waitFor(() => expect(c.loaded.value).toBe(true))
  })

  it('代次守卫：目录切换后旧目录的晚到响应被丢弃', async () => {
    let resolveA!: (v: AgentEntry[]) => void
    vi.mocked(getAgents)
      .mockImplementationOnce(() => new Promise((resolve) => (resolveA = resolve)))
      .mockResolvedValueOnce(AGENTS_B)
    vi.mocked(getCommands).mockReset().mockResolvedValue(COMMANDS)

    const dir = ref('/a')
    const c = useCatalogs(dir)
    void c.load() // /a 在途
    dir.value = '/b' // 切目录 → 代次 +1，/b 立即重拉
    await nextTick()
    expect(getAgents).toHaveBeenCalledTimes(2)

    resolveA(AGENTS_A) // /a 晚到 → 作废
    await vi.waitFor(() => expect(c.agents.value).toStrictEqual(AGENTS_B))
    expect(c.loaded.value).toBe(true)
    expect(c.error.value).toBeNull()
  })

  it('失败不缓存：error 落地且 loaded=false；再 load() 成功后清 error', async () => {
    vi.mocked(getAgents).mockRejectedValueOnce(new Error('目录服务 503'))
    vi.mocked(getCommands).mockResolvedValue(COMMANDS)

    const c = useCatalogs(ref('/work'))
    await c.load()
    expect(c.error.value).toBe('目录服务 503')
    expect(c.loaded.value).toBe(false)
    expect(c.agents.value).toEqual([])

    await c.load() // 失败未落地 → 重试（非 refresh 也可）
    expect(c.error.value).toBeNull()
    expect(c.loaded.value).toBe(true)
    expect(c.agents.value).toStrictEqual(AGENTS_A)
  })

  it('refresh 失败保留旧数据 + error（可重试恢复）', async () => {
    const c = useCatalogs(ref('/work'))
    await c.load()
    vi.mocked(getAgents).mockRejectedValueOnce(new Error('刷新失败'))
    await c.refresh()
    expect(c.error.value).toBe('刷新失败')
    expect(c.agents.value).toStrictEqual(AGENTS_A) // 旧数据兜底保留
    expect(c.loaded.value).toBe(true)

    await c.refresh()
    expect(c.error.value).toBeNull()
    expect(c.agents.value).toStrictEqual(AGENTS_A)
  })

  it('同目录在途 load() 去重（只发一次请求）', async () => {
    let release!: (v: AgentEntry[]) => void
    vi.mocked(getAgents).mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    )
    vi.mocked(getCommands).mockResolvedValue(COMMANDS)

    const c = useCatalogs(ref('/work'))
    const first = c.load()
    const second = c.load() // 在途 → 幂等返回，不重复请求
    expect(getAgents).toHaveBeenCalledTimes(1)
    release(AGENTS_A)
    await Promise.all([first, second])
    expect(c.loaded.value).toBe(true)
  })
})
