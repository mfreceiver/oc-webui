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
 *
 * F4（rev-sgpt stage 评审）目录所有权语义：
 *  - `started` 持久标志——首次 load/refresh 尝试即置位，永不复位；此后任何
 *    目录变化都触发重拉（修复：初次失败 loaded=false/loading=false 时 watcher
 *    不再漏拉新目录）。
 *  - 可见数据恒属当前目录：跨目录拉取发起时立即清空 agents/commands/
 *    loadedDirectory——B 目录加载中/失败期间 A 的旧数据不可见（UI 诚实展示
 *    空 + loading，而非陈旧可操作数据）；仅**同目录** refresh 失败保留旧数据
 *    （现状语义）。
 *  - `loaded` = 「已落地目录 === 当前目录」（computed）——跨目录切换即刻失效，
 *    消费方（MessageView 发送路径）以此守卫陈旧 selectedAgent。
 */
import { computed, ref, watch, type Ref } from 'vue'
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
  /**
   * F4：有效加载态 = 当前目录的 catalog 已成功落地（跨目录切换即刻 false；
   * 失败不置位——可重试）。失败不缓存——下次尝试开始即清 error。
   */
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

  /** F4：agents/commands 当前所属目录（null = 无可信落地数据）。 */
  const loadedDirectory = ref<string | null>(null)
  /** F4：有效加载态绑定当前目录——loadedDirectory 与 directoryRef 一致才真。 */
  const loaded = computed(() => loadedDirectory.value === directoryRef.value)

  /** 代次守卫：每次发起拉取自增；结算时 seq 不一致 → 旧响应丢弃。 */
  let seq = 0
  /** 最近一次发起拉取的目录（同目录在途时 load() 去重，避免重复请求）。 */
  let requestedDirectory: string | null = null
  /**
   * F4：持久 started——首次 load/refresh 尝试即置位，永不复位。目录变化
   * watcher 以此为门：未首次尝试前保持惰性；尝试过一次后（含失败）任何
   * 目录变化都自动重拉。
   */
  let started = false

  async function fetchCatalogs(force: boolean): Promise<void> {
    const directory = directoryRef.value
    if (!force && loaded.value) return
    if (!force && loading.value && requestedDirectory === directory) return
    started = true
    const current = ++seq
    requestedDirectory = directory
    // F4 跨目录数据所有权：目标目录 ≠ 已落地目录 → 旧数据立即清空不可见
    //（B 加载中显示空 + loading；B 失败后 A 数据不复活）。仅同目录 refresh
    // 保留旧数据兜底（现状语义——loadedDirectory 不变则不清）。
    if (loadedDirectory.value !== directory) {
      loadedDirectory.value = null
      agents.value = []
      commands.value = []
    }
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
      loadedDirectory.value = directory
    } catch (err) {
      if (seq !== current) return
      // 失败不置 loadedDirectory：同目录 refresh 失败 → 旧数据保留；
      // 跨目录（上方已清空）→ 保持空。两种情形 error 均落地可重试。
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

  // F4：started 后任何目录变化都重拉（初次失败后切目录亦然）；
  // 未首次调用 load() 前保持惰性，不因目录 ref 变化抢先拉取。
  watch(directoryRef, () => {
    if (started) void load()
  })

  return { agents, commands, loading, error, loaded, load, refresh }
}
