import type {
  PendingDirectoryError,
  PendingResult,
  PermissionEntry,
  QuestionEntry,
  QuestionInfo,
  QuestionOption,
} from '../contracts'
import type { Decoder } from './core'
import {
  array,
  boolean,
  decodeFailure,
  jsonObject,
  nonEmptyString,
  optionalString,
  record,
  stringArray,
} from './core'

function decodeQuestionOption(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): QuestionOption {
  const item = record(value, endpoint, 'question option 须为对象')
  const result: QuestionOption = {
    label: nonEmptyString(item['label'], endpoint, 'question option.label 须为非空字符串'),
  }
  const description = optionalString(item, 'description', endpoint, 'question option.description 须为字符串')
  if (description !== undefined) result.description = description
  return result
}

function decodeQuestionInfo(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): QuestionInfo {
  const item = record(value, endpoint, 'question info 须为对象')
  const result: QuestionInfo = {
    question: nonEmptyString(item['question'], endpoint, 'question 须为非空字符串'),
    options: array(item['options'], endpoint, 'question.options 须为数组').map((option) =>
      decodeQuestionOption(option, endpoint),
    ),
  }
  const header = optionalString(item, 'header', endpoint, 'question.header 须为字符串')
  if (header !== undefined) result.header = header
  if ('multiple' in item) result.multiple = boolean(item['multiple'], endpoint, 'question.multiple 须为布尔')
  if ('custom' in item) result.custom = boolean(item['custom'], endpoint, 'question.custom 须为布尔')
  return result
}

function decodeTool(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): { messageID?: string; callID?: string } {
  const item = record(value, endpoint, 'pending.tool 须为对象')
  const result: { messageID?: string; callID?: string } = {}
  const messageID = optionalString(item, 'messageID', endpoint, 'pending.tool.messageID 须为字符串')
  const callID = optionalString(item, 'callID', endpoint, 'pending.tool.callID 须为字符串')
  if (messageID !== undefined) result.messageID = messageID
  if (callID !== undefined) result.callID = callID
  return result
}

export const decodeQuestionEntry: Decoder<QuestionEntry> = (value, endpoint) => {
  const item = record(value, endpoint, 'question entry 须为对象')
  const result: QuestionEntry = {
    id: nonEmptyString(item['id'], endpoint, 'question.id 须为非空字符串'),
    sessionID: nonEmptyString(item['sessionID'], endpoint, 'question.sessionID 须为非空字符串'),
    directory: nonEmptyString(item['directory'], endpoint, 'question.directory 须为非空字符串'),
    questions: array(item['questions'], endpoint, 'question.questions 须为数组').map((info) =>
      decodeQuestionInfo(info, endpoint),
    ),
  }
  if ('tool' in item) result.tool = decodeTool(item['tool'], endpoint)
  return result
}

export const decodePermissionEntry: Decoder<PermissionEntry> = (value, endpoint) => {
  const item = record(value, endpoint, 'permission entry 须为对象')
  const result: PermissionEntry = {
    id: nonEmptyString(item['id'], endpoint, 'permission.id 须为非空字符串'),
    sessionID: nonEmptyString(item['sessionID'], endpoint, 'permission.sessionID 须为非空字符串'),
    directory: nonEmptyString(item['directory'], endpoint, 'permission.directory 须为非空字符串'),
    permission: nonEmptyString(item['permission'], endpoint, 'permission.permission 须为非空字符串'),
    patterns: stringArray(item['patterns'], endpoint, 'permission.patterns 须为 string[]'),
    metadata: jsonObject(item['metadata'], endpoint, 'permission.metadata 须为 JSON 对象'),
    always: stringArray(item['always'], endpoint, 'permission.always 须为 string[]'),
  }
  if ('tool' in item) result.tool = decodeTool(item['tool'], endpoint)
  return result
}

function decodeDirectoryError(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): PendingDirectoryError {
  const item = record(value, endpoint, 'pending.errors 条目须为对象')
  const result: PendingDirectoryError = {
    directory: nonEmptyString(item['directory'], endpoint, 'pending error.directory 须为非空字符串'),
    code: nonEmptyString(item['code'], endpoint, 'pending error.code 须为非空字符串'),
  }
  const message = optionalString(item, 'message', endpoint, 'pending error.message 须为字符串')
  if (message !== undefined) result.message = message
  return result
}

function pendingDecoder<T>(itemDecoder: Decoder<T>): Decoder<PendingResult<T>> {
  return (value, endpoint) => {
    const root = record(value, endpoint, 'pending 响应须为对象')
    const authoritativeRaw = root['authoritativeDirectories']
    const authoritativeDirectories =
      authoritativeRaw === null
        ? null
        : stringArray(authoritativeRaw, endpoint, 'authoritativeDirectories 须为 string[]|null')
    const result: PendingResult<T> = {
      items: array(root['items'], endpoint, 'pending.items 须为数组').map((item) => itemDecoder(item, endpoint)),
      errors: array(root['errors'], endpoint, 'pending.errors 须为数组').map((item) =>
        decodeDirectoryError(item, endpoint),
      ),
      authoritativeDirectories,
      discoveryComplete: boolean(root['discoveryComplete'], endpoint, 'discoveryComplete 须为布尔'),
    }
    if ('truncated' in root) result.truncated = boolean(root['truncated'], endpoint, 'truncated 须为布尔')
    if (authoritativeDirectories === null && (result.errors.length > 0 || !result.discoveryComplete || result.truncated === true)) {
      throw decodeFailure(endpoint, 'authoritativeDirectories=null 与 partial/truncated envelope 矛盾')
    }
    return result
  }
}

export const decodeQuestions = pendingDecoder(decodeQuestionEntry)
export const decodePermissions = pendingDecoder(decodePermissionEntry)
