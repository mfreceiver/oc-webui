/**
 * useCatalogs 测试：mock @/api/endpoints 的 getAgents/getCommands。
 * v4.5.2：command 清单回归（/command 自动补全数据源）——load 并行拉取
 * agent + command（GET /slimapi/command），两者独立落地互不拖累。
 * 覆盖：惰性（创建不拉取/load 才拉取）、同目录幂等 + refresh 强制、
 * 目录切换重拉（含未 load 前不跟随）、代次守卫（旧响应丢弃）、
 * 失败不缓存（可重试；旧数据保留）、在途去重、
 * F4（rev-sgpt）：初次失败后切目录自动重拉（started 持久）、
 * 跨目录数据所有权（A 数据在 B 在途/失败期间不可见、失败不复活）、
 * v4.5.2：单侧失败独立落地语义 + loaded 需双成功。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { getAgents, getCommands } from '../api/endpoints'
import type { AgentEntry, CommandEntry as ApiCommandEntry } from '../api/protocol'
import { useCatalogs } from './useCatalogs'

vi.mock('../api/endpoints', () => ({
  getAgents: vi.fn(),
  getCommands: vi.fn(),
}))

const AGENTS_A: AgentEntry[] = [
  { name: 'build', mode: 'subagent', native: true, description: '构建代理' },
  { name: 'ghost', hidden: true },
  { name: 'plan', mode: 'primary', description: '规划代理' },
  { name: 'general', mode: 'all' },
  { name: 'default-mode' },
  { name: 'future-mode', mode: 'future' },
]
const VISIBLE_AGENTS_A = [
  { name: 'plan', mode: 'primary', description: '规划代理' },
  { name: 'general', mode: 'all' },
  { name: 'default-mode' },
]
const AGENTS_B: AgentEntry[] = [{ name: 'plan' }]

const COMMANDS_A: ApiCommandEntry[] = [
  { name: 'compact', description: '压缩上下文', hints: { args: true } },
  { name: 'new' },
  { name: 'bad-desc', description: 42 }, // description 非 string → typeof 窄化剔除
]

beforeEach(() => {
  vi.mocked(getAgents).mockReset().mockResolvedValue(AGENTS_A)
  vi.mocked(getCommands).mockReset().mockResolvedValue([])
})

describe('useCatalogs', () => {
  it('惰性：创建 composable 不拉取；首次 load() 才并行拉取 agent + command 并落地', async () => {
    vi.mocked(getCommands).mockResolvedValue(COMMANDS_A)
    const dir = ref('/work')
    const c = useCatalogs(dir)
    expect(getAgents).not.toHaveBeenCalled()
    expect(getCommands).not.toHaveBeenCalled()
    expect(c.loaded.value).toBe(false)

    await c.load()
    expect(getAgents).toHaveBeenCalledWith('/work')
    // v4.5.2：command 清单回归——load 同目录并行发起 /slimapi/command 请求。
    expect(getCommands).toHaveBeenCalledWith('/work')
    expect(c.agents.value).toStrictEqual(VISIBLE_AGENTS_A)
    expect(c.commands.value).toStrictEqual([
      { name: 'compact', description: '压缩上下文', hints: { args: true } },
      { name: 'new' },
      { name: 'bad-desc' },
    ])
    expect(c.loaded.value).toBe(true)
    expect(c.loading.value).toBe(false)
    expect(c.error.value).toBeNull()
  })

  it('v4.5.2：command 失败 agent 成功 → agents 独立落地 + error 置位 + loaded=false（双成功才 loaded）；load() 可重试恢复', async () => {
    vi.mocked(getCommands)
      .mockRejectedValueOnce(new Error('command 503'))
      .mockResolvedValue(COMMANDS_A)
    const c = useCatalogs(ref('/work'))
    await c.load()
    expect(c.agents.value).toStrictEqual(VISIBLE_AGENTS_A) // 成功侧不拖累
    expect(c.commands.value).toEqual([])
    expect(c.error.value).toBe('command 503')
    expect(c.loaded.value).toBe(false) // 半落地不算 loaded（load 幂等守卫可重试）

    await c.load() // loaded=false → 非 refresh 也可重试
    expect(c.error.value).toBeNull()
    expect(c.loaded.value).toBe(true)
    expect(c.commands.value).toHaveLength(3)
  })

  it('v4.5.2：agent 失败 command 成功 → commands 独立落地 + error 置位 + loaded=false', async () => {
    vi.mocked(getAgents).mockRejectedValueOnce(new Error('agent 503'))
    vi.mocked(getCommands).mockResolvedValue(COMMANDS_A)
    const c = useCatalogs(ref('/work'))
    await c.load()
    expect(c.agents.value).toEqual([])
    expect(c.commands.value).toHaveLength(3) // 成功侧不拖累
    expect(c.error.value).toBe('agent 503')
    expect(c.loaded.value).toBe(false)
  })

  it('v4.5.2：跨目录切换 commands 同规清空（F4 所有权——B 在途期间 A 数据不可见）', async () => {
    vi.mocked(getCommands).mockResolvedValue(COMMANDS_A)
    const dir = ref('/a')
    const c = useCatalogs(dir)
    await c.load()
    expect(c.commands.value).toHaveLength(3)

    vi.mocked(getAgents).mockImplementationOnce(() => new Promise(() => {}))
    vi.mocked(getCommands).mockImplementationOnce(() => new Promise(() => {}))
    dir.value = '/b'
    await nextTick()
    expect(c.commands.value).toEqual([]) // A 目录数据清空不可见
    expect(c.agents.value).toEqual([])
    expect(c.loading.value).toBe(true)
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

    const c = useCatalogs(ref('/work'))
    await c.load()
    expect(c.error.value).toBe('目录服务 503')
    expect(c.loaded.value).toBe(false)
    expect(c.agents.value).toEqual([])

    await c.load() // 失败未落地 → 重试（非 refresh 也可）
    expect(c.error.value).toBeNull()
    expect(c.loaded.value).toBe(true)
    expect(c.agents.value).toStrictEqual(VISIBLE_AGENTS_A)
  })

  it('refresh 半失败保留旧数据 + error + loaded 失效（rev-sgpt 门控修复：双成功才 loaded）；再 refresh 恢复', async () => {
    const c = useCatalogs(ref('/work'))
    await c.load()
    vi.mocked(getAgents).mockRejectedValueOnce(new Error('刷新失败'))
    await c.refresh() // agents 失败、commands 成功（base mock）→ 半失败
    expect(c.error.value).toBe('刷新失败')
    expect(c.agents.value).toStrictEqual(VISIBLE_AGENTS_A) // 失败侧旧数据兜底保留
    // ← 原断言 loaded===true 固化了错误行为（同目录 refresh 半失败后
    //   loadedDirectory 未失效 → loaded 仍 true → load() 幂等跳过不重试）。
    expect(c.loaded.value).toBe(false)

    await c.refresh()
    expect(c.error.value).toBeNull()
    expect(c.agents.value).toStrictEqual(VISIBLE_AGENTS_A)
    expect(c.loaded.value).toBe(true)
  })

  it('BLOCKER（rev-sgpt 门控）：初次双成功后同目录 refresh 半失败 → loaded 失效但数据保留；再次 load() 发起双端点重试且期间数据不清空', async () => {
    vi.mocked(getCommands).mockResolvedValue(COMMANDS_A)
    const c = useCatalogs(ref('/work'))
    await c.load()
    expect(c.loaded.value).toBe(true)
    expect(getAgents).toHaveBeenCalledTimes(1)
    expect(getCommands).toHaveBeenCalledTimes(1)

    vi.mocked(getAgents).mockRejectedValueOnce(new Error('agents 刷新失败'))
    await c.refresh() // commands 成功、agents 失败 → 半失败
    expect(c.error.value).toBe('agents 刷新失败')
    expect(c.loaded.value).toBe(false) // 修复点：半失败不得停留 loaded=true
    expect(c.agents.value).toStrictEqual(VISIBLE_AGENTS_A) // 旧数据兜底保留
    expect(c.commands.value).toHaveLength(3) // 成功侧照常落地

    // loaded=false → load() 幂等守卫失效，双端点重试（非只有 refresh 可重试）。
    await c.load()
    expect(getAgents).toHaveBeenCalledTimes(3)
    expect(getCommands).toHaveBeenCalledTimes(3)
    expect(c.loaded.value).toBe(true)
    expect(c.error.value).toBeNull()
    expect(c.agents.value).toStrictEqual(VISIBLE_AGENTS_A)
  })

  it('同目录 refresh 双侧失败 → loaded 同样失效（完整性以最近一次结算为准）+ 旧数据保留；重试恢复', async () => {
    vi.mocked(getCommands).mockResolvedValue(COMMANDS_A)
    const c = useCatalogs(ref('/work'))
    await c.load()
    vi.mocked(getAgents).mockRejectedValueOnce(new Error('a 失败'))
    vi.mocked(getCommands).mockRejectedValueOnce(new Error('c 失败'))
    await c.refresh()
    expect(c.error.value).toBe('a 失败') // error 取最先失败侧（agents 优先）
    expect(c.loaded.value).toBe(false)
    expect(c.agents.value).toStrictEqual(VISIBLE_AGENTS_A) // 双侧旧数据均保留
    expect(c.commands.value).toHaveLength(3)

    await c.refresh()
    expect(c.loaded.value).toBe(true)
    expect(c.error.value).toBeNull()
  })

  it('同目录在途 load() 去重（只发一次请求）', async () => {
    let release!: (v: AgentEntry[]) => void
    vi.mocked(getAgents).mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    )

    const c = useCatalogs(ref('/work'))
    const first = c.load()
    const second = c.load() // 在途 → 幂等返回，不重复请求
    expect(getAgents).toHaveBeenCalledTimes(1)
    release(AGENTS_A)
    await Promise.all([first, second])
    expect(c.loaded.value).toBe(true)
  })

  it('F4：初次 load 失败后切目录仍自动重拉新目录（started 持久不复位）', async () => {
    vi.mocked(getAgents).mockRejectedValueOnce(new Error('初次失败'))
    const dir = ref('/a')
    const c = useCatalogs(dir)
    await c.load()
    expect(c.error.value).toBe('初次失败')
    expect(c.loaded.value).toBe(false)
    expect(c.loading.value).toBe(false)
    expect(getAgents).toHaveBeenCalledTimes(1)

    dir.value = '/b'
    await nextTick()
    // 修复前：loaded=false && loading=false → watcher 门为假，漏拉新目录。
    expect(getAgents).toHaveBeenCalledTimes(2)
    expect(getAgents).toHaveBeenLastCalledWith('/b')
    await vi.waitFor(() => expect(c.loaded.value).toBe(true))
    expect(c.error.value).toBeNull()
  })

  it('F4：A 成功→切 B：B 在途期间旧数据清空不可见；B 失败后 A 数据不复活、error 为 B 的', async () => {
    let rejectB!: (e: Error) => void
    vi.mocked(getAgents)
      .mockReset()
      .mockResolvedValueOnce(AGENTS_A) // /a 首次
      .mockImplementationOnce(
        () => new Promise<AgentEntry[]>((_, reject) => (rejectB = reject)),
      ) // /b 挂起
    const dir = ref('/a')
    const c = useCatalogs(dir)
    await c.load()
    expect(c.loaded.value).toBe(true)
    expect(c.agents.value).toStrictEqual(VISIBLE_AGENTS_A)

    dir.value = '/b'
    await nextTick()
    // B 在途：A 数据已清空（UI 诚实展示空 + loading，而非陈旧可操作数据）。
    expect(c.agents.value).toEqual([])
    expect(c.loading.value).toBe(true)
    expect(c.loaded.value).toBe(false) // 有效加载态绑定当前目录
    expect(c.error.value).toBeNull()

    rejectB(new Error('B 目录 503'))
    await vi.waitFor(() => expect(c.error.value).toBe('B 目录 503'))
    expect(c.agents.value).toEqual([]) // A 数据不复活
    expect(c.loaded.value).toBe(false)
    expect(c.loading.value).toBe(false)
  })
})
