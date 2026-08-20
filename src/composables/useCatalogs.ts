/**
 * 目录级 agent + command catalog（M3 Wave 1「agent/command 选择器」；
 * M5 曾移除 command 清单，v4.5.2 随 /command 发送回归——补全建议数据源）。
 *
 * 按需加载：创建 composable 不拉取，首次 load() 才发起；同目录已落地时 load()
 * 幂等（refresh() 强制重拉）。目录切换重拉（§6.1 红线：catalog 随会话资源目录
 * 绑定，directory 由调用方以 Ref 传入——MessageView 用 props.directory）。
 *
 * 竞态防护：代次守卫 seq（useSessionList 同款模式）——目录切换后旧响应丢弃。
 * 错误不缓存：每次尝试开始即清 error；失败不置 loaded（可重试），已落地的
 * 旧数据保留（refresh 失败时 UI 兜底展示旧 catalog）。
 *
 * v4.5.2 双清单语义（agents + commands 并行拉取，Promise.allSettled）：
 *  - **独立落地互不拖累**：任一侧成功即更新自身数据（agents 失败不拦 commands
 *    落地，反之亦然）；失败侧保留旧值（同目录 refresh）或保持空（跨目录已清）。
 *  - **error 取最先失败侧**（agents 在前——主要 catalog 优先展示）。
 *  - **loaded = 属主目录匹配 && 双侧都成功**（字段语义分离，rev-sgpt 门控
 *    修复——此前 loadedDirectory 兼任两职，同目录 refresh 半失败时它不变
 *    → loaded 仍 true → load() 幂等跳过不重试、发送 agent 守卫继续放行）：
 *    · loadedDirectory 只表达**数据属主**（可见数据属于哪个目录——跨目录
 *      清空判据），任一侧落地即归属当前目录；
 *    · complete 表达**完整性**（最近一次结算双侧都成功）；半失败/全失败
 *      → complete=false → loaded=false，但数据**保留兜底展示**且下次
 *      load() 即重试（幂等守卫基于 loaded，不基于 refresh）；
 *    · 发送路径 agent 守卫（catalogsLoaded）保持保守：commands 失败而
 *      agents 成功时 selectedAgent 不附带（省略 agent，服务端按默认处理）。
 *
 * F4（rev-sgpt stage 评审）目录所有权语义：
 *  - `started` 持久标志——首次 load/refresh 尝试即置位，永不复位；此后任何
 *    目录变化都触发重拉（修复：初次失败 loaded=false/loading=false 时 watcher
 *    不再漏拉新目录）。
 *  - 可见数据恒属当前目录：跨目录拉取发起时立即清空 agents/commands/
 *    loadedDirectory——B 目录加载中/失败期间 A 的旧数据不可见（UI 诚实展示
 *    空 + loading，而非陈旧可操作数据）；仅**同目录** refresh 失败保留旧数据
 *    （现状语义）。
 *  - `loaded` = 「已落地目录 === 当前目录 && complete」——跨目录切换即刻
 *    失效，消费方（MessageView 发送路径）以此守卫陈旧 selectedAgent。
 */
import { computed, ref, watch, type Ref } from 'vue'
import { getAgents, getCommands } from '../api/endpoints'
import type { AgentEntry as ApiAgentEntry, CommandEntry as ApiCommandEntry } from '../api/protocol'

/**
 * UI 视图类型（composable 边界窄化产物）：
 * API 层（endpoints.getAgents）已对 name 非空字符串 fail-closed；
 * 可选展示字段在此处以 typeof 窄化——畸形类型按缺省处理（不致命，不渲染即可），
 * UI 组件由此获得强类型（protocol 层保持宽松透传，不在此收紧）。
 */
export interface AgentEntry {
  name: string
  description?: string
  mode?: string
  /** API 原始隐藏标志；useCatalogs 在数据边界过滤后 UI 通常只收到 false/缺省。 */
  hidden?: boolean
  native?: boolean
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

/**
 * v4.5.2：command UI 视图类型（narrowAgent 同款窄化）。hints 保持 unknown
 * 原样透传（当前 UI 不消费，未来接入参数提示时再收紧）。
 */
export interface CommandEntry {
  name: string
  description?: string
  agent?: string
  hints?: unknown
}

function narrowCommand(entry: ApiCommandEntry): CommandEntry {
  const out: CommandEntry = { name: entry.name }
  const description = asString(entry.description)
  if (description !== undefined) out.description = description
  const agent = asString(entry.agent)
  if (agent !== undefined) out.agent = agent
  if (entry.hints !== undefined) out.hints = entry.hints
  return out
}

/**
 * Wave 2 R8：agent 模式显式 allowlist。未知/未来 mode fail-closed，不得因为
 * `mode !== 'subagent'` 而意外进入主选择器。
 */
function isVisibleAgent(entry: ApiAgentEntry): boolean {
  if (entry.hidden === true) return false
  return entry.mode == null || entry.mode === 'primary' || entry.mode === 'all'
}

export interface UseCatalogsReturn {
  agents: Ref<AgentEntry[]>
  /** v4.5.2：command 清单（/command 补全建议数据源；UI 视图类型窄化后）。 */
  commands: Ref<CommandEntry[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  /**
   * F4：有效加载态 = 当前目录的 catalog 已成功落地（跨目录切换即刻 false；
   * 失败不置位——可重试）。失败不缓存——下次尝试开始即清 error。
   * v4.5.2：**双侧（agents + commands）都成功才 true**——同目录 refresh
   * 半失败/全失败即失效（数据保留兜底展示，load() 可重试），见头部注释
   * 「双清单语义」（属主 loadedDirectory 与完整性 complete 字段分离）。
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

  /**
   * F4：数据属主目录——当前 agents/commands 可见数据所属目录（null = 无
   * 可信落地数据）。**只表达所有权**（fetch 起点跨目录清空判据），不表达
   * 完整性——rev-sgpt 门控修复：此前它兼任「双端点完整成功」标志，同目录
   * refresh 半失败时不变 → loaded 仍 true。任一侧落地即归属当前目录
   * （成功侧数据可信属于该目录；完整性另由 complete 表达）。
   */
  const loadedDirectory = ref<string | null>(null)
  /**
   * 最近一次结算的完整性：agents + commands **双侧都成功**才 true；任一
   * 失败（半/全）即 false。loaded = 属主匹配 && complete——失败后数据保留
   * 兜底展示，但视为未验证完整 → load() 幂等守卫失效可重试。
   */
  const complete = ref(false)
  /** F4：有效加载态绑定当前目录——属主一致且双侧完整才真。 */
  const loaded = computed(() => loadedDirectory.value === directoryRef.value && complete.value)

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
    // v4.5.2：agents + commands 并行拉取、独立落地（allSettled）——一侧失败
    // 不拖累另一侧数据；error 取最先失败侧；属主/完整性分离结算（见下）。
    const [agentsResult, commandsResult] = await Promise.allSettled([
      getAgents(directory),
      getCommands(directory),
    ])
    if (seq !== current) return // 目录已切换 → 本组响应作废
    let landed = false // 本组是否有任一侧落地（决定属主目录归属）
    let firstError: string | null = null
    if (agentsResult.status === 'fulfilled') {
      agents.value = agentsResult.value.filter(isVisibleAgent).map(narrowAgent)
      landed = true
    } else {
      firstError = errorMessage(agentsResult.reason)
    }
    if (commandsResult.status === 'fulfilled') {
      commands.value = commandsResult.value.map(narrowCommand)
      landed = true
    } else if (firstError === null) {
      firstError = errorMessage(commandsResult.reason)
    }
    if (firstError !== null) {
      // 失败（半/全）：error 落地可重试；complete 失效 → loaded=false（数据
      // 保留兜底展示，下次 load() 即重试——幂等守卫不吞掉半失败）。
      // 成功侧已独立落地 → 属主目录归属当前目录（数据可信属于它）；
      // 全失败不置位（同目录 refresh 时旧数据属主不变，跨目录保持空）。
      error.value = firstError
      complete.value = false
      if (landed) loadedDirectory.value = directory
    } else {
      loadedDirectory.value = directory
      complete.value = true
    }
    if (seq === current) loading.value = false
  }

  function errorMessage(reason: unknown): string {
    return reason instanceof Error ? reason.message : String(reason)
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
