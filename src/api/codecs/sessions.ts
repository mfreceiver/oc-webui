import type {
  CreatedSession,
  ForkedSession,
  SessionDetailsResult,
  SessionModel,
  SessionProject,
  SessionRevert,
  SessionSkeletonV4,
  SessionStatus,
  SessionSummary,
  SessionsResult,
  TodoEntry,
} from '../contracts'
import type { Decoder } from './core'
import {
  array,
  boolean,
  decodeFailure,
  finiteNumber,
  integer,
  nonEmptyString,
  nullable,
  optionalString,
  record,
  string,
  stringArray,
} from './core'

function nonNegativeNumber(value: unknown, endpoint: Parameters<Decoder<unknown>>[1], issue: string): number {
  const decoded = finiteNumber(value, endpoint, issue)
  if (decoded < 0) throw decodeFailure(endpoint, issue)
  return decoded
}

function decodeProject(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): SessionProject {
  const item = record(value, endpoint, 'session.project 须为对象或 null')
  const result: SessionProject = {
    id: nonEmptyString(item['id'], endpoint, 'session.project.id 须为非空字符串'),
    worktree: nonEmptyString(item['worktree'], endpoint, 'session.project.worktree 须为非空字符串'),
  }
  const name = optionalString(item, 'name', endpoint, 'session.project.name 须为字符串')
  if (name !== undefined) result.name = name
  return result
}

function decodeModel(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): SessionModel {
  const item = record(value, endpoint, 'session.model 须为对象或 null')
  const result: SessionModel = {
    id: nonEmptyString(item['id'], endpoint, 'session.model.id 须为非空字符串'),
    providerID: nonEmptyString(item['providerID'], endpoint, 'session.model.providerID 须为非空字符串'),
  }
  const variant = optionalString(item, 'variant', endpoint, 'session.model.variant 须为字符串')
  if (variant !== undefined) result.variant = variant
  return result
}

function decodeSummary(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): SessionSummary {
  const item = record(value, endpoint, 'session.summary 须为对象或 null')
  return {
    additions: nonNegativeNumber(item['additions'], endpoint, 'session.summary.additions 须为非负数'),
    deletions: nonNegativeNumber(item['deletions'], endpoint, 'session.summary.deletions 须为非负数'),
    files: nonNegativeNumber(item['files'], endpoint, 'session.summary.files 须为非负数'),
  }
}

function decodeRevert(value: unknown, endpoint: Parameters<Decoder<unknown>>[1]): SessionRevert {
  const item = record(value, endpoint, 'session.revert 须为对象或 null')
  const result: SessionRevert = {
    messageID: nonEmptyString(item['messageID'], endpoint, 'session.revert.messageID 须为非空字符串'),
  }
  const partID = optionalString(item, 'partID', endpoint, 'session.revert.partID 须为字符串')
  if (partID !== undefined) result.partID = partID
  return result
}

export const decodeSessionSkeletonV4: Decoder<SessionSkeletonV4> = (value, endpoint) => {
  const item = record(value, endpoint, 'session 须为对象')
  const time = record(item['time'], endpoint, 'session.time 须为对象')
  const projectID = nullable(item['projectID'], (raw) => string(raw, endpoint, 'session.projectID 须为 string|null'))
  const result: SessionSkeletonV4 = {
    id: nonEmptyString(item['id'], endpoint, 'session.id 须为非空字符串'),
    directory: nonEmptyString(item['directory'], endpoint, 'session.directory 须为非空字符串'),
    parentID: nullable(item['parentID'], (raw) => string(raw, endpoint, 'session.parentID 须为 string|null')),
    projectID,
    title: string(item['title'], endpoint, 'session.title 须为字符串'),
    agent: nullable(item['agent'], (raw) => string(raw, endpoint, 'session.agent 须为 string|null')),
    model: nullable(item['model'], (raw) => decodeModel(raw, endpoint)),
    time: {
      created: nonNegativeNumber(time['created'], endpoint, 'session.time.created 须为非负数'),
      updated: nonNegativeNumber(time['updated'], endpoint, 'session.time.updated 须为非负数'),
      archived: nullable(time['archived'], (raw) => nonNegativeNumber(raw, endpoint, 'session.time.archived 须为非负 number|null')),
    },
    summary: nullable(item['summary'], (raw) => decodeSummary(raw, endpoint)),
    tokens_input: nullable(item['tokens_input'], (raw) => nonNegativeNumber(raw, endpoint, 'tokens_input 须为非负 number|null')),
    tokens_output: nullable(item['tokens_output'], (raw) => nonNegativeNumber(raw, endpoint, 'tokens_output 须为非负 number|null')),
    tokens_reasoning: nullable(item['tokens_reasoning'], (raw) => nonNegativeNumber(raw, endpoint, 'tokens_reasoning 须为非负 number|null')),
    tokens_cache_read: nullable(item['tokens_cache_read'], (raw) => nonNegativeNumber(raw, endpoint, 'tokens_cache_read 须为非负 number|null')),
    tokens_cache_write: nullable(item['tokens_cache_write'], (raw) => nonNegativeNumber(raw, endpoint, 'tokens_cache_write 须为非负 number|null')),
    revert: nullable(item['revert'], (raw) => decodeRevert(raw, endpoint)),
    partial: boolean(item['partial'], endpoint, 'session.partial 须为布尔'),
    degraded: boolean(item['degraded'], endpoint, 'session.degraded 须为布尔'),
  }
  if (projectID === null) {
    if ('project' in item) throw decodeFailure(endpoint, 'projectID=null 时 project 必须缺席')
  } else {
    if (!('project' in item)) throw decodeFailure(endpoint, 'projectID 非空时 project 必须在场')
    result.project = nullable(item['project'], (raw) => decodeProject(raw, endpoint))
    if (result.project !== null && result.project.id !== projectID) {
      throw decodeFailure(endpoint, 'session.project.id 与 projectID 不一致')
    }
  }
  if (result.partial && !result.degraded) throw decodeFailure(endpoint, 'session.partial=true 必须蕴含 degraded=true')
  return result
}

export const decodeSessionSkeletons: Decoder<SessionSkeletonV4[]> = (value, endpoint) =>
  array(value, endpoint, 'session 数组响应须为数组').map((item) => decodeSessionSkeletonV4(item, endpoint))

export const decodeSessionsResult: Decoder<SessionsResult> = (value, endpoint) => {
  const root = record(value, endpoint, 'sessions 响应须为对象')
  return {
    items: array(root['items'], endpoint, 'sessions.items 须为数组').map((item) =>
      decodeSessionSkeletonV4(item, endpoint),
    ),
    nextCursor: nullable(root['nextCursor'], (raw) => nonEmptyString(raw, endpoint, 'nextCursor 须为非空 string|null')),
    complete: boolean(root['complete'], endpoint, 'sessions.complete 须为布尔'),
    degraded: boolean(root['degraded'], endpoint, 'sessions.degraded 须为布尔'),
  }
}

export const decodeSessionStatus: Decoder<Record<string, SessionStatus>> = (value, endpoint) => {
  const root = record(value, endpoint, 'sessions/status 响应须为对象')
  const result: Record<string, SessionStatus> = {}
  for (const [sessionID, raw] of Object.entries(root)) {
    const item = record(raw, endpoint, `sessions/status.${sessionID} 须为对象`)
    const type = item['type']
    if (type !== 'busy' && type !== 'idle' && type !== 'retry') {
      throw decodeFailure(endpoint, `sessions/status.${sessionID}.type 非法`)
    }
    const status: SessionStatus = { type }
    if ('turnIncarnation' in item) status.turnIncarnation = integer(item['turnIncarnation'], endpoint, 'turnIncarnation 须为整数')
    if ('turn' in item) status.turn = integer(item['turn'], endpoint, 'turn 须为整数')
    if (('turnIncarnation' in status) !== ('turn' in status)) {
      throw decodeFailure(endpoint, 'turnIncarnation 与 turn 必须配对出现')
    }
    result[sessionID] = status
  }
  return result
}

export const decodeSessionDetailsResult: Decoder<SessionDetailsResult> = (value, endpoint) => {
  const root = record(value, endpoint, 'sessions/details 响应须为对象')
  return {
    sessions: array(root['sessions'], endpoint, 'sessions/details.sessions 须为数组').map((item) =>
      decodeSessionSkeletonV4(item, endpoint),
    ),
    missing: stringArray(root['missing'], endpoint, 'sessions/details.missing 须为 string[]'),
  }
}

export const decodeCreatedSession: Decoder<CreatedSession> = (value, endpoint) => {
  const root = record(value, endpoint, 'create session 响应须为对象')
  return { id: nonEmptyString(root['id'], endpoint, 'create session.id 须为非空字符串') }
}

export const decodeForkedSession: Decoder<ForkedSession> = (value, endpoint) => {
  const root = record(value, endpoint, 'fork session 响应须为对象')
  return { id: nonEmptyString(root['id'], endpoint, 'fork session.id 须为非空字符串') }
}

export const decodeTodos: Decoder<TodoEntry[]> = (value, endpoint) =>
  array(value, endpoint, 'todo 响应须为数组').map((raw) => {
    const item = record(raw, endpoint, 'todo 条目须为对象')
    return {
      content: nonEmptyString(item['content'], endpoint, 'todo.content 须为非空字符串'),
      status: nonEmptyString(item['status'], endpoint, 'todo.status 须为非空字符串'),
      priority: nonEmptyString(item['priority'], endpoint, 'todo.priority 须为非空字符串'),
    }
  })
