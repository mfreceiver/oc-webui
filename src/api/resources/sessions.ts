import type {
  CommandInput,
  CreateSessionInput,
  CreatedSession,
  ForkedSession,
  FileDiff,
  QueryEntry,
  RevertInput,
  SessionDetailsResult,
  SessionSkeletonV4,
  SessionStatus,
  SessionsQuery,
  SessionsResult,
  TodoEntry,
  UpdateSessionInput,
} from '../contracts'
import {
  decodeCreatedSession,
  decodeForkedSession,
  decodeFileDiffs,
  decodeSessionDetailsResult,
  decodeSessionSkeletonV4,
  decodeSessionStatus,
  decodeSessionsResult,
  decodeTodos,
} from '../codecs'
import { request } from '../transport'
import { READ_RETRY, WRITE_RETRY } from './policies'
import { addQuery, requiredID } from './query'

export interface RequestOptions {
  signal?: AbortSignal
}

export interface DirectoryRequestOptions extends RequestOptions {
  directory: string
}

function signalOption(options: RequestOptions | undefined): { signal?: AbortSignal } {
  return options?.signal === undefined ? {} : { signal: options.signal }
}

/** GET global canonical v4 sessions (§4/§13). */
export function listSessions(query: SessionsQuery = {}, options?: RequestOptions): Promise<SessionsResult> {
  const entries: Array<readonly [string, string]> = []
  addQuery(entries, 'archived', query.archived)
  addQuery(entries, 'parent', query.parent)
  addQuery(entries, 'search', query.search)
  addQuery(entries, 'cursor', query.cursor)
  addQuery(entries, 'limit', query.limit)
  return request({
    path: '/slimapi/sessions',
    method: 'GET',
    query: entries,
    retry: READ_RETRY,
    cache: 'none',
    response: { kind: 'json', decode: decodeSessionsResult },
    ...signalOption(options),
  })
}

/** GET canonical single session (§13.5; see contract ambiguity report). */
export function getSession(sessionID: string, options: DirectoryRequestOptions): Promise<SessionSkeletonV4> {
  return request({
    path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}`,
    method: 'GET',
    directory: options.directory,
    retry: READ_RETRY,
    cache: 'none',
    response: { kind: 'json', decode: decodeSessionSkeletonV4 },
    ...signalOption(options),
  })
}

/** GET global session status map (§10.1 thin status). */
export function getSessionStatus(options?: RequestOptions & { directory?: string }): Promise<Record<string, SessionStatus>> {
  const spec = {
    path: '/slimapi/sessions/status' as const,
    method: 'GET' as const,
    retry: READ_RETRY,
    cache: 'none' as const,
    response: { kind: 'json' as const, decode: decodeSessionStatus },
    ...signalOption(options),
  }
  return options?.directory === undefined ? request(spec) : request({ ...spec, directory: options.directory })
}

/** POST batch canonical details (§18). */
export function getSessionDetails(sids: readonly string[], options?: RequestOptions): Promise<SessionDetailsResult> {
  return request({
    path: '/slimapi/sessions/details',
    method: 'POST',
    body: { sids },
    retry: READ_RETRY,
    cache: 'none',
    response: { kind: 'json', decode: decodeSessionDetailsResult },
    ...signalOption(options),
  })
}

/** POST session creation (§10.1 write #1). */
export function createSession(input: CreateSessionInput, options: DirectoryRequestOptions): Promise<CreatedSession> {
  return request({
    path: '/slimapi/session',
    method: 'POST',
    directory: options.directory,
    body: input,
    retry: WRITE_RETRY,
    cache: 'none',
    response: { kind: 'json', decode: decodeCreatedSession },
    ...signalOption(options),
  })
}

/** POST-equivalent session update (§16.2-a). */
export function updateSession(
  sessionID: string,
  input: UpdateSessionInput,
  options: DirectoryRequestOptions,
): Promise<void> {
  return request<void>({
    path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}`,
    method: 'POST',
    directory: options.directory,
    body: input,
    retry: WRITE_RETRY,
    cache: 'none',
    response: { kind: 'void' },
    ...signalOption(options),
  })
}

/** POST-equivalent archive action, optional explicit patch body (§16.2-c). */
export function archiveSession(
  sessionID: string,
  options: DirectoryRequestOptions,
  input?: UpdateSessionInput,
): Promise<void> {
  return request<void>({
    path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}/archive`,
    method: 'POST',
    directory: options.directory,
    retry: WRITE_RETRY,
    cache: 'none',
    response: { kind: 'void' },
    ...(input === undefined ? {} : { body: input }),
    ...signalOption(options),
  })
}

/** POST-equivalent delete action (§16.2-b). */
export function deleteSession(sessionID: string, options: DirectoryRequestOptions): Promise<void> {
  return request<void>({
    path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}/delete`,
    method: 'POST',
    directory: options.directory,
    retry: WRITE_RETRY,
    cache: 'none',
    response: { kind: 'void' },
    ...signalOption(options),
  })
}

/** POST abort current turn (§10.1 write #5). */
export function abortSession(sessionID: string, options: DirectoryRequestOptions): Promise<void> {
  return request<void>({
    path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}/abort`,
    method: 'POST',
    directory: options.directory,
    retry: WRITE_RETRY,
    cache: 'none',
    response: { kind: 'void' },
    ...signalOption(options),
  })
}

/** POST command (§10.1 write #12). */
export function executeCommand(
  sessionID: string,
  input: CommandInput,
  options: DirectoryRequestOptions,
): Promise<void> {
  return request<void>({
    path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}/command`,
    method: 'POST',
    directory: options.directory,
    body: input,
    retry: WRITE_RETRY,
    cache: 'none',
    response: { kind: 'void' },
    ...signalOption(options),
  })
}


/** GET thin todo list (§10.1 read group). */
export function getTodos(sessionID: string, options: DirectoryRequestOptions): Promise<TodoEntry[]> {
  return request({
    path: `/slimapi/sessions/${requiredID(sessionID, 'sessionID')}/todo`, method: 'GET', directory: options.directory,
    retry: READ_RETRY, cache: 'etag', response: { kind: 'json', decode: decodeTodos }, ...signalOption(options),
  })
}

/** GET canonical direct children through the global v4 sessions facade. */
export async function getChildren(sessionID: string, options: DirectoryRequestOptions): Promise<SessionSkeletonV4[]> {
  const parent = requiredID(sessionID, 'sessionID')
  const items: SessionSkeletonV4[] = []
  let cursor: string | undefined
  for (;;) {
    const page = await listSessions(
      { parent, limit: 500, ...(cursor === undefined ? {} : { cursor }) },
      signalOption(options),
    )
    items.push(...page.items)
    if (page.complete || page.nextCursor === null) return items
    cursor = page.nextCursor
  }
}

/** GET thin session diff (§10.1 read group). */
export function getDiff(sessionID: string, messageID: string | undefined, options: DirectoryRequestOptions): Promise<FileDiff[]> {
  const query: QueryEntry[] = []
  addQuery(query, 'messageID', messageID)
  return request({
    path: `/slimapi/sessions/${requiredID(sessionID, 'sessionID')}/diff`, method: 'GET', query, directory: options.directory,
    retry: READ_RETRY, cache: 'etag', response: { kind: 'json', decode: decodeFileDiffs }, ...signalOption(options),
  })
}

/** POST fork; slimapi passes through the new session body and its stable id. */
export function forkSession(sessionID: string, input: { messageID?: string }, options: DirectoryRequestOptions): Promise<ForkedSession> {
  return request({
    path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}/fork`, method: 'POST', directory: options.directory,
    body: input, retry: WRITE_RETRY, cache: 'none', response: { kind: 'json', decode: decodeForkedSession }, ...signalOption(options),
  })
}

/** POST single-step revert; unstable upstream body intentionally discarded (§10.1 write #8). */
export function revertSession(sessionID: string, input: RevertInput, options: DirectoryRequestOptions): Promise<void> {
  return request({
    path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}/revert`, method: 'POST', directory: options.directory,
    body: input, retry: WRITE_RETRY, cache: 'none', response: { kind: 'void' }, ...signalOption(options),
  })
}
