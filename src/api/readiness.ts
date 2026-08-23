/**
 * readiness 分类器与 expand 能力门（F-007/F-008，2026-08 审计整改批 3）。
 *
 * 权威依据（冻结契约 docs/archive/audit/evidence/contract-notes.md）：
 * - C-030：U 十一项全集（slimapi 4.11.0 起 readiness.required 由十项扩为
 *   十一项）= selector.v4 / session.list.global.v4 /
 *   session.single.projection.v4 / messages.expand.v4 / providers.redacted.v4 /
 *   events.global.replay.v4 / events.token.replay.v4 / representation.vary.v4 /
 *   method.boundary.v4 / session.post-actions.v4 / sessions.details.v4。
 *   服务端恒发全集 required；satisfied ⊆ U。
 * - C-031：门控 = 按 feature ID 独立门控；ready 仅聚合指示器
 *   （ready ⇔ f(required)⊆f(satisfied)），不作全局闸门、不得由 current 推断。
 * - C-032 opt-in 公式：optIn(F) = localV4RevisionEnabled && (4 in available)
 *   && (F ∈ capabilities["4"].readiness.satisfied)。三条件缺一不可；
 *   current==4 仅信息性。本项目 v4-only 构建 localV4RevisionEnabled 恒 true。
 * - C-033 七矛盾条件（客户端侧分类；载荷仍 200，须 fail-close 修订面语义）：
 *   ① ready 与 f(required)⊆f(satisfied) 子集判定不一致；
 *   ② required ≠ U；
 *   ③ 任一数组含未知 ID（∉ U）；
 *   ④ 数组非 string[] / 形状不可解析（readiness 非对象 / ready 非布尔等）；
 *   ⑤ expand 键与 messages.expand.v4 ∈ satisfied 任一方向不一致
 *     （含 readiness 缺席而 expand 存在）；
 *   ⑥ expand 键存在而形状非法（非对象 / categories 非 string[] /
 *     fragmentMaxBytes 非正有限数值）；
 *   ⑦ session.post-actions.v4 ∈ satisfied 而 method.boundary.v4 ∉ satisfied。
 *   命中任一 → 全部修订面语义 fail-close（opt-in 恒 false、不得从 current
 *   推断 readiness），console.warn 上报（单用户部署，warn 即运维渠道）。
 * - C-021/C-022：expand 探测**恒读 capabilities["3"].expand**（12 类目 +
 *   fragmentMaxBytes），不因 ?v=4 改读他键；capabilities["4"].readiness /
 *   capabilities["4"].expand 为修订键，expand 键须与 messages.expand.v4 ∈
 *   satisfied 双向一致（矛盾条件 ⑤）。
 * - C-023：消费方必须忽略未知字段（开放对象容忍）。
 *
 * 本模块为纯函数库：不 import endpoints（endpoints → readiness 单向依赖，
 * 避免环）。调用方传入 mode 快照（endpoints.snapshotMode()）。
 */
import type { ModeInfo } from './endpoints'
import type { MessageSkeleton } from './protocol'

/** C-030 U 十一项全集（slimapi 4.11.0 新增第 11 项 sessions.details.v4）。 */
export const READINESS_FEATURE_IDS: ReadonlySet<string> = new Set([
  'selector.v4',
  'session.list.global.v4',
  'session.single.projection.v4',
  'messages.expand.v4',
  'providers.redacted.v4',
  'events.global.replay.v4',
  'events.token.replay.v4',
  'representation.vary.v4',
  'method.boundary.v4',
  'session.post-actions.v4',
  'sessions.details.v4',
])

/** C-032 公式第一条件：本项目 v4-only 构建，本地修订开关恒开（注释化依据）。 */
const LOCAL_V4_REVISION_ENABLED = true

/** C-033 矛盾条件编号（①–⑦ 对应 1–7）。 */
export type ReadinessContradiction = 1 | 2 | 3 | 4 | 5 | 6 | 7

/** 分类结果。contradiction 非空 = 命中 C-033（fail-close 全部修订面）。 */
export interface ReadinessClassification {
  contradiction: ReadinessContradiction | null
  /** envelope 内 ready 聚合值（缺省 null——不作闸门，仅诊断）。 */
  ready: boolean | null
  /** envelope 内 satisfied 集（形状不可解析时 null）。 */
  satisfied: ReadonlySet<string> | null
}

/** C-032 opt-in 门控结果。contradiction 时 enabled 恒 false。 */
export interface OptInResult {
  enabled: boolean
  contradiction: ReadinessContradiction | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/**
 * C-033 分类器（纯函数）。判定顺序确定性（先形状后语义，先 required 链后
 * expand 链）：④ 形状 → ② required≠U → ③ 未知 ID → ① ready 子集不一致 →
 * ⑥ expand 形状 → ⑤ expand/readiness 双向一致 → ⑦ post-actions 依赖。
 * capabilities["4"] 缺席（4.0.0 旧 sidecar）= 无 readiness——**非矛盾**，
 * 分类为 contradiction=null 且 satisfied=null（opt-in 自然 false）。
 */
export function classifyReadiness(caps4: unknown): ReadinessClassification {
  if (!isRecord(caps4)) {
    return { contradiction: null, ready: null, satisfied: null }
  }
  const hasReadiness = 'readiness' in caps4
  const readiness = caps4['readiness']
  if (!hasReadiness || readiness === undefined) {
    // readiness 缺席：仅当 expand 键也不存在才是合法旧形态；expand 存在
    // → 矛盾 ⑤（readiness 缺席而 expand 存在）。
    if ('expand' in caps4 && caps4['expand'] !== undefined) {
      return { contradiction: 5, ready: null, satisfied: null }
    }
    return { contradiction: null, ready: null, satisfied: null }
  }
  if (!isRecord(readiness)) {
    return { contradiction: 4, ready: null, satisfied: null }
  }
  const ready: boolean | null =
    readiness['ready'] === undefined ? null : typeof readiness['ready'] === 'boolean' ? readiness['ready'] : null
  if (ready === null && readiness['ready'] !== undefined) {
    return { contradiction: 4, ready: null, satisfied: null }
  }
  const requiredRaw = readiness['required']
  const satisfiedRaw = readiness['satisfied']
  // required 服务端恒发全集（C-030）；缺失视作 ≠U（矛盾 ②），非 string[] 视作
  // 形状不可解析（矛盾 ④）。satisfied 缺失容忍为空集（子集关系仍可判定）。
  if (requiredRaw === undefined) {
    return { contradiction: 2, ready, satisfied: null }
  }
  if (!isStringArray(requiredRaw)) {
    return { contradiction: 4, ready, satisfied: null }
  }
  if (satisfiedRaw !== undefined && !isStringArray(satisfiedRaw)) {
    return { contradiction: 4, ready, satisfied: null }
  }
  const required = requiredRaw as string[]
  const satisfied = new Set<string>(satisfiedRaw ?? [])
  // ③ 未知 ID（两数组任一）
  if (required.some((id) => !READINESS_FEATURE_IDS.has(id)) || [...satisfied].some((id) => !READINESS_FEATURE_IDS.has(id))) {
    return { contradiction: 3, ready, satisfied }
  }
  // ② required ≠ U（集合相等）
  if (required.length !== READINESS_FEATURE_IDS.size || !required.every((id) => READINESS_FEATURE_IDS.has(id))) {
    return { contradiction: 2, ready, satisfied }
  }
  // ① ready 与子集判定不一致（ready 缺席不可判，跳过）
  const subsetHolds = required.every((id) => satisfied.has(id))
  if (ready === true && !subsetHolds) {
    return { contradiction: 1, ready, satisfied }
  }
  if (ready === false && subsetHolds) {
    return { contradiction: 1, ready, satisfied }
  }
  // ⑥ expand 键形状
  const hasExpand = 'expand' in caps4 && caps4['expand'] !== undefined
  if (hasExpand && !isValidExpandShape(caps4['expand'])) {
    return { contradiction: 6, ready, satisfied }
  }
  // ⑤ expand 键与 messages.expand.v4 ∈ satisfied 双向一致
  const expandAdvertised = satisfied.has('messages.expand.v4')
  if (hasExpand !== expandAdvertised) {
    return { contradiction: 5, ready, satisfied }
  }
  // ⑦ post-actions 依赖 method.boundary
  if (satisfied.has('session.post-actions.v4') && !satisfied.has('method.boundary.v4')) {
    return { contradiction: 7, ready, satisfied }
  }
  return { contradiction: null, ready, satisfied }
}

/** C-022 expand 修订键形状：{categories: string[], fragmentMaxBytes: 正有限数值}。 */
function isValidExpandShape(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (!isStringArray(value['categories'])) return false
  const bytes = value['fragmentMaxBytes']
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0
}

/** warn 去重（同一矛盾+快照只报一次；单用户部署 console.warn 即上报）。 */
const warnedSnapshots = new Set<string>()

export function warnReadinessContradiction(mode: ModeInfo | null, contradiction: ReadinessContradiction): void {
  const key = `${contradiction}:${JSON.stringify(mode?.versions?.capabilities?.['4']?.['readiness'] ?? null)}:${JSON.stringify(mode?.versions?.capabilities?.['4']?.['expand'] ?? null)}`
  if (warnedSnapshots.has(key)) return
  warnedSnapshots.add(key)
  console.warn(
    `[readiness] 发现服务端 readiness 矛盾（C-033 条件 ${contradiction}）——修订面语义已 fail-close（POST 等效路由/v4 expand 消费不启用，不以 current 推断）。请核对 sidecar 版本与 /slimapi/versions 载荷。`,
  )
}

/**
 * C-032 opt-in 门控：localV4RevisionEnabled && (4 in available) &&
 * (F ∈ satisfied)。矛盾分类存在 → 恒 false（fail-close，不回退静态键、不从
 * current 推断）。调用方在 enabled=false 时回 modeWrite 4.0.0 既有通道。
 */
export function optInFeature(mode: ModeInfo | null, feature: string): OptInResult {
  const caps4 = mode?.versions?.capabilities?.['4']
  const classification = classifyReadiness(caps4)
  if (classification.contradiction !== null) {
    warnReadinessContradiction(mode, classification.contradiction)
    return { enabled: false, contradiction: classification.contradiction }
  }
  const availableIncludes4 = mode?.versions?.available?.includes(4) ?? false
  const enabled = LOCAL_V4_REVISION_ENABLED && availableIncludes4 && (classification.satisfied?.has(feature) ?? false)
  return { enabled, contradiction: null }
}

/** F-008 expand 门结果。 */
export interface ExpandGate {
  enabled: boolean
  /** enabled=false 的确定性原因（UI 降级文案依据；无主观重试意义）。 */
  reason: 'no-mode' | 'contradiction' | 'v3-expand-missing' | null
  /** 12 类目集（enabled 时非空）。 */
  categories: ReadonlySet<string>
  /** 单片段字节上限（enabled 时 >0）。 */
  fragmentMaxBytes: number
}

const EMPTY_GATE: ExpandGate = {
  enabled: false,
  reason: null,
  categories: new Set<string>(),
  fragmentMaxBytes: 0,
}

/**
 * F-008 expand 能力门（纯函数）：探测恒读 capabilities["3"].expand（C-021）；
 * capabilities["4"] readiness/expand 修订键矛盾（C-033 ⑤/⑥ 等）→ fail-close。
 * 不可用或矛盾时调用方**不得发送 expand 请求**，走确定性 UI 降级。
 */
export function expandCapabilityGate(mode: ModeInfo | null): ExpandGate {
  const caps4 = mode?.versions?.capabilities?.['4']
  const classification = classifyReadiness(caps4)
  if (classification.contradiction !== null) {
    warnReadinessContradiction(mode, classification.contradiction)
    return { ...EMPTY_GATE, reason: 'contradiction' }
  }
  if (mode === null) {
    return { ...EMPTY_GATE, reason: 'no-mode' }
  }
  const probe = mode.versions?.capabilities?.['3']?.['expand']
  if (!isValidExpandShape(probe)) {
    // 旧 sidecar（4.0.0 前）无 ["3"].expand 键——容忍缺失（C-022），确定性降级。
    return { ...EMPTY_GATE, reason: 'v3-expand-missing' }
  }
  const shape = probe as { categories: string[]; fragmentMaxBytes: number }
  return {
    enabled: true,
    reason: null,
    categories: new Set<string>(shape.categories),
    fragmentMaxBytes: shape.fragmentMaxBytes,
  }
}

/** F-008：404 thin_route_not_found（旧 sidecar 未挂 expand 路由）判定。 */
export function isThinRouteNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'thin_route_not_found'
  )
}

/**
 * F-008 防御分支：/full 回退时从 MessageSkeleton 提取目标 part 文本。
 * MessagePartSkeleton 为开放对象（wire 无闭合 schema）——按常见键防御提取
 * （顶层 text/output/error/snapshot/url；data 子对象同键）。不可达场景下的
 * best-effort：提取不到返回 null（调用方走确定性降级，不抛错）。
 */
export function extractFullPartText(full: MessageSkeleton, partID?: string): string | null {
  const parts = Array.isArray(full['parts']) ? (full['parts'] as unknown[]) : []
  const candidates =
    partID === undefined
      ? parts
      : parts.filter((part) => isRecord(part) && part['id'] === partID)
  const keys = ['text', 'output', 'error', 'snapshot', 'url'] as const
  for (const part of candidates) {
    if (!isRecord(part)) continue
    for (const key of keys) {
      const value = part[key]
      if (typeof value === 'string' && value !== '') return value
    }
    const data = part['data']
    if (isRecord(data)) {
      for (const key of keys) {
        const value = data[key]
        if (typeof value === 'string' && value !== '') return value
      }
    }
  }
  return null
}
