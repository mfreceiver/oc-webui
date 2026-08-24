import type {
  AgentEntry,
  CommandEntry,
  ModelEntry,
  ModelLimit,
  ProviderEntry,
  ProvidersResult,
} from '../contracts'
import type { Decoder } from './core'
import { array, boolean, decodeFailure, integer, nonEmptyString, optionalString, record, stringArray } from './core'

function compareUtf8(left: string, right: string): number {
  const encoder = new TextEncoder()
  const a = encoder.encode(left)
  const b = encoder.encode(right)
  const length = Math.min(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const difference = a[index]! - b[index]!
    if (difference !== 0) return difference
  }
  return a.length - b.length
}

function assertSortedUnique(values: readonly string[], endpoint: Parameters<Decoder<unknown>>[1], issue: string): void {
  for (let index = 1; index < values.length; index += 1) {
    if (compareUtf8(values[index - 1]!, values[index]!) >= 0) throw decodeFailure(endpoint, issue)
  }
}

export const decodeAgents: Decoder<AgentEntry[]> = (value, endpoint) =>
  array(value, endpoint, 'agent 响应须为数组').map((raw) => {
    const item = record(raw, endpoint, 'agent 条目须为对象')
    const result: AgentEntry = {
      name: nonEmptyString(item['name'], endpoint, 'agent.name 须为非空字符串'),
    }
    const description = item['description']
    if (description !== undefined && description !== null) {
      result.description = nonEmptyString(description, endpoint, 'agent.description 须为非空字符串')
    }
    const mode = item['mode']
    if (mode !== undefined && mode !== null) {
      result.mode = nonEmptyString(mode, endpoint, 'agent.mode 须为非空字符串')
    }
    if ('hidden' in item) result.hidden = item['hidden'] === null ? null : boolean(item['hidden'], endpoint, 'agent.hidden 须为布尔或 null')
    if ('native' in item) result.native = item['native'] === null ? null : boolean(item['native'], endpoint, 'agent.native 须为布尔或 null')
    return result
  })

export const decodeCommands: Decoder<CommandEntry[]> = (value, endpoint) =>
  array(value, endpoint, 'command 响应须为数组').map((raw) => {
    const item = record(raw, endpoint, 'command 条目须为对象')
    const result: CommandEntry = {
      name: nonEmptyString(item['name'], endpoint, 'command.name 须为非空字符串'),
    }
    const description = item['description']
    if (description !== undefined && description !== null) {
      result.description = nonEmptyString(description, endpoint, 'command.description 须为非空字符串')
    }
    const agent = optionalString(item, 'agent', endpoint, 'command.agent 须为字符串')
    if (agent !== undefined) result.agent = agent
    if ('hints' in item && item['hints'] !== null) {
      result.hints = stringArray(item['hints'], endpoint, 'command.hints 须为 string[]')
    }
    return result
  })

function decodeLimit(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): ModelLimit | undefined {
  if (value === undefined) return undefined
  const raw = record(value, endpoint, 'model.limit 须为对象')
  const result: ModelLimit = {}
  for (const key of ['context', 'input', 'output'] as const) {
    if (key in raw) result[key] = integer(raw[key], endpoint, `model.limit.${key} 须为整数`)
  }
  return result
}

function decodeModel(value: unknown, endpoint: Parameters<Decoder<unknown>>[1], providerID: string): ModelEntry {
  const item = record(value, endpoint, 'provider.models 条目须为对象')
  const decodedProviderID = nonEmptyString(item['providerID'], endpoint, 'model.providerID 须为非空字符串')
  if (decodedProviderID !== providerID) throw decodeFailure(endpoint, 'model.providerID 与所属 provider.id 不一致')
  const result: ModelEntry = {
    id: nonEmptyString(item['id'], endpoint, 'model.id 须为非空字符串'),
    name: nonEmptyString(item['name'], endpoint, 'model.name 须为非空字符串'),
    providerID: decodedProviderID,
  }
  const status = optionalString(item, 'status', endpoint, 'model.status 须为字符串')
  if (status !== undefined) result.status = status
  if ('variants' in item) {
    result.variants = stringArray(item['variants'], endpoint, 'model.variants 须为 string[]')
    assertSortedUnique(result.variants, endpoint, 'model.variants 须按 UTF-8 升序且无重复')
  }
  const limit = decodeLimit(item['limit'], endpoint)
  if (limit !== undefined) result.limit = limit
  return result
}

function decodeProvider(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): ProviderEntry {
  const item = record(value, endpoint, 'providers 条目须为对象')
  const id = nonEmptyString(item['id'], endpoint, 'provider.id 须为非空字符串')
  const result: ProviderEntry = {
    id,
    name: nonEmptyString(item['name'], endpoint, 'provider.name 须为非空字符串'),
    models: array(item['models'], endpoint, 'provider.models 须为数组').map((model) =>
      decodeModel(model, endpoint, id),
    ),
  }
  const source = optionalString(item, 'source', endpoint, 'provider.source 须为字符串')
  if (source !== undefined) result.source = source
  return result
}

export const decodeProviders: Decoder<ProvidersResult> = (value, endpoint) => {
  const root = record(value, endpoint, 'providers 响应须为对象')
  const keys = Object.keys(root).sort()
  if (keys.length !== 2 || keys[0] !== 'default' || keys[1] !== 'providers') {
    throw decodeFailure(endpoint, 'providers 顶层必须恰含 default/providers')
  }
  const providers = array(root['providers'], endpoint, 'providers.providers 须为数组').map((item) =>
    decodeProvider(item, endpoint),
  )
  assertSortedUnique(providers.map((provider) => provider.id), endpoint, 'providers 须按 id 的 UTF-8 升序且无重复')
  for (const provider of providers) {
    assertSortedUnique(provider.models.map((model) => model.id), endpoint, 'provider.models 须按 id 的 UTF-8 升序且无重复')
  }
  const defaultsRaw = record(root['default'], endpoint, 'providers.default 须为对象')
  const defaults: Record<string, string> = {}
  for (const [providerID, modelID] of Object.entries(defaultsRaw)) {
    defaults[providerID] = nonEmptyString(modelID, endpoint, 'providers.default 值须为非空字符串')
    const provider = providers.find((item) => item.id === providerID)
    if (provider === undefined || !provider.models.some((model) => model.id === defaults[providerID])) {
      throw decodeFailure(endpoint, 'providers.default 引用未知 provider/model')
    }
  }
  return { providers, default: defaults }
}
