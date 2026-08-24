import type {
  ExpandRef,
  ExpandResult,
  MessageInfo,
  MessagePart,
  MessageSkeleton,
  MessagesQuery,
  MessagesResult,
  PartFile,
} from '../contracts'
import type { Decoder } from './core'
import { EXPAND_CATEGORIES } from './discovery'
import {
  array,
  decodeFailure,
  finiteNumber,
  jsonObject,
  nonEmptyString,
  optionalString,
  record,
  string,
  stringArray,
} from './core'

function decodeExpandRef(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): ExpandRef {
  const item = record(value, endpoint, 'expandRef 须为对象')
  const category = string(item['category'], endpoint, 'expandRef.category 须为字符串')
  if (!EXPAND_CATEGORIES.includes(category as (typeof EXPAND_CATEGORIES)[number])) {
    throw decodeFailure(endpoint, 'expandRef.category 未知')
  }
  const result: ExpandRef = {
    category: category as ExpandRef['category'],
    messageID: nonEmptyString(item['messageID'], endpoint, 'expandRef.messageID 须为非空字符串'),
    href: nonEmptyString(item['href'], endpoint, 'expandRef.href 须为非空字符串'),
  }
  const partID = optionalString(item, 'partID', endpoint, 'expandRef.partID 须为字符串')
  if (partID !== undefined) result.partID = partID
  return result
}

function decodeExpandRefs(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): ExpandRef[] {
  return array(value, endpoint, 'expandRefs 须为数组').map((item) => decodeExpandRef(item, endpoint))
}

function decodePartFile(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): PartFile {
  const item = record(value, endpoint, 'part.files 条目须为对象')
  const result: PartFile = {
    path: nonEmptyString(item['path'], endpoint, 'part.files.path 须为非空字符串'),
  }
  if ('additions' in item) result.additions = finiteNumber(item['additions'], endpoint, 'part.files.additions 须为数值')
  if ('deletions' in item) result.deletions = finiteNumber(item['deletions'], endpoint, 'part.files.deletions 须为数值')
  const status = optionalString(item, 'status', endpoint, 'part.files.status 须为字符串')
  if (status !== undefined) result.status = status
  return result
}

function decodeInfo(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): MessageInfo {
  const item = record(value, endpoint, 'message.info 须为对象')
  const role = item['role']
  if (role !== 'user' && role !== 'assistant') throw decodeFailure(endpoint, 'message.info.role 须为 user|assistant')
  const timeRaw = record(item['time'], endpoint, 'message.info.time 须为对象')
  const time: MessageInfo['time'] = {
    created: finiteNumber(timeRaw['created'], endpoint, 'message.info.time.created 须为数值'),
  }
  if ('completed' in timeRaw) time.completed = finiteNumber(timeRaw['completed'], endpoint, 'message.info.time.completed 须为数值')
  const result: MessageInfo = {
    id: nonEmptyString(item['id'], endpoint, 'message.info.id 须为非空字符串'),
    sessionID: nonEmptyString(item['sessionID'], endpoint, 'message.info.sessionID 须为非空字符串'),
    role,
    time,
  }
  if ('expandRefs' in item) result.expandRefs = decodeExpandRefs(item['expandRefs'], endpoint)
  if ('tokens' in item) result.tokens = jsonObject(item['tokens'], endpoint, 'message.info.tokens 须为对象')
  const modelID = optionalString(item, 'modelID', endpoint, 'message.info.modelID 须为字符串')
  if (modelID !== undefined) result.modelID = modelID
  const providerID = optionalString(item, 'providerID', endpoint, 'message.info.providerID 须为字符串')
  if (providerID !== undefined) result.providerID = providerID
  const agent = optionalString(item, 'agent', endpoint, 'message.info.agent 须为字符串')
  if (agent !== undefined) result.agent = agent
  return result
}

function decodePart(
  value: unknown,
  endpoint: Parameters<Decoder<unknown>>[1],
  messageSessionID: string,
): MessagePart {
  const item = record(value, endpoint, 'message.parts 条目须为对象')
  const result: MessagePart & { tool?: string } = {
    id: nonEmptyString(item['id'], endpoint, 'part.id 须为非空字符串'),
    sessionID: 'sessionID' in item
      ? nonEmptyString(item['sessionID'], endpoint, 'part.sessionID 须为非空字符串')
      : messageSessionID,
    messageID: nonEmptyString(item['messageID'], endpoint, 'part.messageID 须为非空字符串'),
    type: nonEmptyString(item['type'], endpoint, 'part.type 须为非空字符串'),
  }
  if ('text' in item) {
    result.text = item['text'] === null ? null : string(item['text'], endpoint, 'part.text 须为 string|null')
  }
  if ('files' in item) {
    result.files = array(item['files'], endpoint, 'part.files 须为归一化对象数组').map((file) =>
      decodePartFile(file, endpoint),
    )
  }
  if ('filesTotal' in item) result.filesTotal = finiteNumber(item['filesTotal'], endpoint, 'part.filesTotal 须为数值')
  if ('expandRefs' in item) result.expandRefs = decodeExpandRefs(item['expandRefs'], endpoint)
  if ('state' in item) result.state = jsonObject(item['state'], endpoint, 'part.state 须为 JSON 对象')
  if ('tool' in item) result.tool = nonEmptyString(item['tool'], endpoint, 'part.tool 须为非空字符串')
  return result
}

export const decodeMessageSkeleton: Decoder<MessageSkeleton> = (value, endpoint) => {
  const root = record(value, endpoint, 'message skeleton 须为对象')
  const info = decodeInfo(root['info'], endpoint)
  const parts = array(root['parts'], endpoint, 'message.parts 须为数组').map((part) =>
    decodePart(part, endpoint, info.sessionID),
  )
  if (parts.some((part) => part.sessionID !== info.sessionID || part.messageID !== info.id)) {
    throw decodeFailure(endpoint, 'message part 外键与 info 不一致')
  }
  const result: MessageSkeleton = { info, parts }
  const fingerprint = optionalString(root, 'contentFingerprint', endpoint, 'contentFingerprint 须为字符串')
  if (fingerprint !== undefined) result.contentFingerprint = fingerprint
  return result
}

export const decodeExpandResult: Decoder<ExpandResult> = (value, endpoint) => {
  const root = record(value, endpoint, 'expand 响应须为对象')
  const category = string(root['category'], endpoint, 'expand.category 须为字符串')
  if (!EXPAND_CATEGORIES.includes(category as (typeof EXPAND_CATEGORIES)[number])) {
    throw decodeFailure(endpoint, 'expand.category 未知')
  }
  const result: ExpandResult = {
    category: category as ExpandResult['category'],
    messageID: nonEmptyString(root['messageID'], endpoint, 'expand.messageID 须为非空字符串'),
    data: jsonObject(root['data'], endpoint, 'expand.data 须为 JSON 对象'),
  }
  const partID = optionalString(root, 'partID', endpoint, 'expand.partID 须为字符串')
  if (partID !== undefined) result.partID = partID
  return result
}

export interface MessagesDecodeContext {
  query: MessagesQuery
}

export function messagesDecoder(context: MessagesDecodeContext): Decoder<MessagesResult> {
  return (value, endpoint) => {
    const root = record(value, endpoint, 'messages 响应须为对象')
    const items = array(root['items'], endpoint, 'messages.items 须为数组').map((item) =>
      decodeMessageSkeleton(item, endpoint),
    )
    const nextCursor = root['nextCursor'] === null
      ? null
      : nonEmptyString(root['nextCursor'], endpoint, 'messages.nextCursor 须为 non-empty string|null')
    const nextSince = optionalString(root, 'nextSince', endpoint, 'messages.nextSince 须为字符串')

    if (context.query.since !== undefined) {
      if ('removed' in root) {
        const result: Extract<MessagesResult, { kind: 'delta' }> = {
          kind: 'delta',
          items,
          removed: stringArray(root['removed'], endpoint, 'messages.removed 须为 string[]'),
        }
        if (nextSince !== undefined) result.nextSince = nextSince
        return result
      }
      if (nextSince === undefined) throw decodeFailure(endpoint, 'reset 结果缺 nextSince')
      return { kind: 'reset', items, nextCursor, nextSince }
    }
    if ('removed' in root) throw decodeFailure(endpoint, '非 since 请求不得返回 removed')
    const result: Extract<MessagesResult, { kind: 'full' }> = { kind: 'full', items, nextCursor }
    if (nextSince !== undefined) result.nextSince = nextSince
    return result
  }
}
