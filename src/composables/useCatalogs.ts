/**
 * 目录级 agent/command catalog（M3 Wave 1，mvp-plan §4 屏 2「agent/command 选择器」）。
 *
 * 按需加载：创建 composable 不拉取，首次 load() 才发起；同目录已落地时 load()
 * 幂等（refresh() 强制重拉）。目录切换重拉（§6.1 红线：catalog 随会话资源目录
 * 绑定，directory 由调用方以 Ref 传入——MessageView 用 props.directory）。
 *
 * 竞态防护：代次守卫 seq（useSessionList 同款模式）——目录切换后旧响应丢弃。
 * 错误不缓存：每次尝试开始即清 error；失败不置 loaded（可重试），已落地的
 * 旧数据保留（refresh 失败时 UI 兜底展示旧 catalog）。
 */
import { ref, watch, type Ref } from 'vue'
import { getAgents, getCommands } from '../api/endpoints'
import type {
  AgentEntry as ApiAgentEntry,
  CommandEntry as ApiCommandEntry,
} from '../api/protocol'

/**
 * UI 视图类型（composable 边界窄化产物）：
 * API 层（endpoints.getAgents/getCommands）已对 name 非空字符串 fail-closed；
 * 可选展示字段在此处以 typeof 窄化——畸形类型按缺省处理（不致命，不渲染即可），
 * UI 组件由此获得强类型（protocol 层保持宽松透传，不在此收紧）。
 */
export interface AgentEntry {
  name: string
  description?: string
  mode?: string
  /** 选择器过滤 hidden !== true（原样存储，过滤在视图层）。 */
  hidden?: boolean
  native?: boolean
}

/** agent 上游 schema 可选且常为 null（sidecar 逐字保留）；hints UI 不消费，不窄化。 */
export interface CommandEntry {
  name: string
  description?: string
  agent?: string | null
  hints?: unknown
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function narrowAgent(entry: ApiAgentEntry): AgentEntry {
  // 仅置有值键（undefined 键在 toStrictEqual 语义下与缺省不等——保持输出紧凑）
  const out: AgentEntry = { name: entry.name }
  const description = asString(entry.description)
  if (description !== undefined) out.description = description
  const mode = asString(entry.mode)
  if (mode !== undefined) out.mode = mode
  if (typeof entry.hidden === 'boolean') out.hidden = entry.hidden
  if (typeof entry.native === 'boolean') out.native = entry.native
  return out
}

function narrowCommand(entry: ApiCommandEntry): CommandEntry {
  const out: CommandEntry = { name: entry.name }
  const description = asString(entry.description)
  if (description !== undefined) out.description = description
  if (typeof entry.agent === 'string' || entry.agent === null) out.agent = entry.agent
  if (entry.hints !== undefined) out.hints = entry.hints
  return out
}

export interface UseCatalogsReturn {
  agents: Ref<AgentEntry[]>
  commands: Ref<CommandEntry[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** 当前目录 catalog 已成功落地（失败不置位——可重试）。 */
  loaded: Ref<boolean>
  /** 按需加载：首次调用才拉取；同目录已落地/在途时幂等。 */
  load(): Promise<void>
  /** 强制重拉（忽略已落地缓存；失败重试也走这里）。 */
  refresh(): Promise<void>
}

export function useCatalogs(directoryRef: Ref<string>): UseCatalogsReturn {
  const agents = ref<AgentEntry[]>([])
  const commands = ref<CommandEntry[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const loaded = ref(false)

  /** 代次守卫：每次发起拉取自增；结算时 seq 不一致 → 旧响应丢弃。 */
  let seq = 0
  /** 已成功落地的目录；与当前目录不一致 → load() 需重拉。 */
  let loadedDirectory: string | null = null
  /** 最近一次发起拉取的目录（同目录在途时 load() 去重，避免重复请求）。 */
  let requestedDirectory: string | null = null

  async function fetchCatalogs(force: boolean): Promise<void> {
    const directory = directoryRef.value
    if (!force && loaded.value && loadedDirectory === directory) return
    if (!force && loading.value && requestedDirectory === directory) return
    const current = ++seq
    requestedDirectory = directory
    loading.value = true
    error.value = null // 错误不缓存：新一次尝试即清除
    try {
      const [a, c] = await Promise.all([
        getAgents(directory),
        getCommands(directory),
      ])
      if (seq !== current) return // 目录已切换 → 本响应作废
      agents.value = a.map(narrowAgent)
      commands.value = c.map(narrowCommand)
      loaded.value = true
      loadedDirectory = directory
    } catch (err) {
      if (seq !== current) return
      // 失败不置 loaded/loadedDirectory → load()/refresh() 可重试；
      // 已落地的旧 agents/commands 保留供 UI 兜底展示。
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      if (seq === current) loading.value = false
    }
  }

  function load(): Promise<void> {
    return fetchCatalogs(false)
  }

  function refresh(): Promise<void> {
    return fetchCatalogs(true)
  }

  // 目录切换重拉（§6.1）：仅在已开始加载（已落地或在途）后跟随——
  // 未调用过 load() 前保持惰性，不因目录 ref 变化抢先拉取。
  watch(directoryRef, () => {
    if (loaded.value || loading.value) void load()
  })

  return { agents, commands, loading, error, loaded, load, refresh }
}
