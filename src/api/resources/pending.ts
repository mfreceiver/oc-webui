import { decodePermissions, decodeQuestions } from '../codecs'
import type { PendingResult, PermissionEntry, PermissionReply, QuestionEntry } from '../contracts'
import { request } from '../transport'
import type { DirectoryRequestOptions, RequestOptions } from './sessions'
import { READ_RETRY, WRITE_RETRY } from './policies'
import { requiredID } from './query'

function signal(options: RequestOptions): { signal?: AbortSignal } { return options.signal === undefined ? {} : { signal: options.signal } }

export function getQuestions(options: RequestOptions = {}): Promise<PendingResult<QuestionEntry>> {
  return request({ path: '/slimapi/questions', method: 'GET', retry: READ_RETRY, cache: 'none', response: { kind: 'json', decode: decodeQuestions }, ...signal(options) })
}

export function getPermissions(options: RequestOptions = {}): Promise<PendingResult<PermissionEntry>> {
  return request({ path: '/slimapi/permissions', method: 'GET', retry: READ_RETRY, cache: 'none', response: { kind: 'json', decode: decodePermissions }, ...signal(options) })
}

export function replyQuestion(questionID: string, answers: string[][], options: DirectoryRequestOptions): Promise<void> {
  return request({ path: `/slimapi/question/${requiredID(questionID, 'questionID')}/reply`, method: 'POST', directory: options.directory, body: { answers }, retry: WRITE_RETRY, cache: 'none', response: { kind: 'void' }, ...signal(options) })
}

export function rejectQuestion(questionID: string, options: DirectoryRequestOptions): Promise<void> {
  return request({ path: `/slimapi/question/${requiredID(questionID, 'questionID')}/reject`, method: 'POST', directory: options.directory, retry: WRITE_RETRY, cache: 'none', response: { kind: 'void' }, ...signal(options) })
}

export function replyPermission(sessionID: string, permissionID: string, reply: PermissionReply, options: DirectoryRequestOptions): Promise<void> {
  return request({ path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}/permissions/${requiredID(permissionID, 'permissionID')}`, method: 'POST', directory: options.directory, body: { response: reply }, retry: WRITE_RETRY, cache: 'none', response: { kind: 'void' }, ...signal(options) })
}
