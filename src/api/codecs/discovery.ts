import type {
  ExpandCategory,
  ReadinessFeatureID,
  V4Capabilities,
  VersionsV4,
} from '../contracts'
import type { Decoder } from './core'
import {
  array,
  boolean,
  decodeFailure,
  finiteNumber,
  integer,
  record,
  string,
} from './core'

export const READINESS_FEATURE_IDS: readonly ReadinessFeatureID[] = [
  'events.global.replay.v4',
  'events.token.replay.v4',
  'messages.expand.v4',
  'method.boundary.v4',
  'providers.redacted.v4',
  'representation.vary.v4',
  'selector.v4',
  'session.list.global.v4',
  'session.post-actions.v4',
  'session.single.projection.v4',
  'sessions.details.v4',
]

export const EXPAND_CATEGORIES: readonly ExpandCategory[] = [
  'info_summary_diffs',
  'part_text',
  'part_reasoning',
  'part_state_output',
  'part_state_error',
  'part_state_input_full',
  'part_state_metadata_full',
  'part_state_attachments',
  'part_url',
  'part_source',
  'part_snapshot',
  'compaction_full',
]

function sameOrderedStrings(actual: unknown[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((value, index) => value === expected[index])
}

function decodeFeatureArray(value: unknown, endpoint: Parameters<Decoder<unknown>>[1], name: string): ReadinessFeatureID[] {
  const raw = array(value, endpoint, `${name} 须为 string[]`)
  const allowed = new Set<string>(READINESS_FEATURE_IDS)
  const result = raw.map((item) => string(item, endpoint, `${name} 含非字符串`))
  if (result.some((item) => !allowed.has(item))) throw decodeFailure(endpoint, `${name} 含未知 feature ID`)
  return result as ReadinessFeatureID[]
}

export const decodeVersionsV4: Decoder<VersionsV4> = (value, endpoint) => {
  const root = record(value, endpoint, 'versions 响应须为对象')
  if (integer(root['current'], endpoint, 'versions.current 须为整数') !== 4) {
    throw decodeFailure(endpoint, 'versions.current 必须为 4')
  }
  const available = array(root['available'], endpoint, 'versions.available 须为数组')
  if (available.length !== 1 || available[0] !== 4) {
    throw decodeFailure(endpoint, 'versions.available 必须精确为 [4]')
  }
  const capabilitiesRoot = record(root['capabilities'], endpoint, 'versions.capabilities 须为对象')
  const caps = record(capabilitiesRoot['4'], endpoint, 'versions.capabilities["4"] 须为对象')
  for (const key of [
    'globalSessions',
    'auxiliaryFilters',
    'sseReplay',
    'qpImmediateFull',
    'messagesSince',
    'fileRaw',
    'tokenFrameSeq',
  ] as const) {
    if (caps[key] !== true) throw decodeFailure(endpoint, `capabilities["4"].${key} 必须为 true`)
  }

  const readinessRaw = record(caps['readiness'], endpoint, 'capabilities["4"].readiness 须为对象')
  const required = decodeFeatureArray(readinessRaw['required'], endpoint, 'readiness.required')
  const satisfied = decodeFeatureArray(readinessRaw['satisfied'], endpoint, 'readiness.satisfied')
  if (!sameOrderedStrings(required, READINESS_FEATURE_IDS)) {
    throw decodeFailure(endpoint, 'readiness.required 与十一项全集或顺序不一致')
  }
  if (new Set(satisfied).size !== satisfied.length) {
    throw decodeFailure(endpoint, 'readiness.satisfied 含重复 feature ID')
  }
  if (!sameOrderedStrings(satisfied, [...satisfied].sort())) {
    throw decodeFailure(endpoint, 'readiness.satisfied 未按 UTF-8 字节序规范化')
  }
  const ready = boolean(readinessRaw['ready'], endpoint, 'readiness.ready 须为布尔')
  const derivedReady = required.every((id) => satisfied.includes(id))
  if (ready !== derivedReady) throw decodeFailure(endpoint, 'readiness.ready 与 required⊆satisfied 矛盾')
  if (satisfied.includes('session.post-actions.v4') && !satisfied.includes('method.boundary.v4')) {
    throw decodeFailure(endpoint, 'session.post-actions.v4 缺 method.boundary.v4 依赖')
  }

  const expandRaw = record(caps['expand'], endpoint, 'capabilities["4"].expand 须为对象')
  const categories = array(expandRaw['categories'], endpoint, 'expand.categories 须为数组').map((item) =>
    string(item, endpoint, 'expand.categories 含非字符串'),
  )
  if (!sameOrderedStrings(categories, EXPAND_CATEGORIES)) {
    throw decodeFailure(endpoint, 'expand.categories 与十二项有序清单不一致')
  }
  const fragmentMaxBytes = finiteNumber(
    expandRaw['fragmentMaxBytes'],
    endpoint,
    'expand.fragmentMaxBytes 须为有限数值',
  )
  if (fragmentMaxBytes <= 0) throw decodeFailure(endpoint, 'expand.fragmentMaxBytes 须大于 0')
  if (!satisfied.includes('messages.expand.v4')) {
    throw decodeFailure(endpoint, 'expand 已广告但 messages.expand.v4 未 satisfied')
  }

  const decodedCapabilities: V4Capabilities = {
    globalSessions: true,
    auxiliaryFilters: true,
    sseReplay: true,
    qpImmediateFull: true,
    messagesSince: true,
    fileRaw: true,
    tokenFrameSeq: true,
    readiness: { ready, required, satisfied },
    expand: { categories: categories as ExpandCategory[], fragmentMaxBytes },
  }
  return { current: 4, available: [4], capabilities: { '4': decodedCapabilities } }
}
