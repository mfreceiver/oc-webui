import { decodeExpandResult, decodeMessageSkeleton, messagesDecoder } from '../codecs'
import type { ExpandCategory, ExpandResult, MessageSkeleton, MessagesQuery, MessagesResult, PromptInput, QueryEntry } from '../contracts'
import { request } from '../transport'
import type { DirectoryRequestOptions } from './sessions'
import { READ_RETRY, WRITE_RETRY } from './policies'
import { addQuery, requiredID } from './query'

function signal(options: DirectoryRequestOptions): { signal?: AbortSignal } {
  return options.signal === undefined ? {} : { signal: options.signal }
}

/** GET canonical skeleton list or forward delta (§10.2/§10.3). */
export function listMessages(sessionID: string, query: MessagesQuery, options: DirectoryRequestOptions): Promise<MessagesResult> {
  if (query.before !== undefined && query.since !== undefined) throw new TypeError('before 与 since 互斥')
  const entries: QueryEntry[] = []
  addQuery(entries, 'limit', query.limit)
  addQuery(entries, 'before', query.before)
  addQuery(entries, 'since', query.since)
  return request({
    path: `/slimapi/messages/${requiredID(sessionID, 'sessionID')}`, method: 'GET', query: entries, directory: options.directory,
    retry: READ_RETRY, cache: 'etag', response: { kind: 'json', decode: messagesDecoder({ query }) }, ...signal(options),
  })
}

/** GET one full message; always 200 and no ETag (§10.1/§10.2). */
export function getMessageFull(sessionID: string, messageID: string, options: DirectoryRequestOptions): Promise<MessageSkeleton> {
  return request({
    path: `/slimapi/messages/${requiredID(sessionID, 'sessionID')}/full/${requiredID(messageID, 'messageID')}`, method: 'GET',
    directory: options.directory, retry: READ_RETRY, cache: 'none', response: { kind: 'json', decode: decodeMessageSkeleton }, ...signal(options),
  })
}

/** GET one category-specific expansion fragment (§14). */
export function getExpand(
  sessionID: string,
  category: ExpandCategory,
  messageID: string,
  partID: string | undefined,
  options: DirectoryRequestOptions,
): Promise<ExpandResult> {
  const suffix = partID === undefined ? '' : `/${requiredID(partID, 'partID')}`
  return request({
    path: `/slimapi/messages/${requiredID(sessionID, 'sessionID')}/expand/${category}/${requiredID(messageID, 'messageID')}${suffix}`,
    method: 'GET', directory: options.directory, retry: READ_RETRY, cache: 'none',
    response: { kind: 'json', decode: decodeExpandResult }, ...signal(options),
  })
}

/** POST asynchronous prompt; success has no business payload (§10.1 write #4). */
export function sendPrompt(sessionID: string, input: PromptInput, options: DirectoryRequestOptions): Promise<void> {
  return request({
    path: `/slimapi/session/${requiredID(sessionID, 'sessionID')}/prompt_async`, method: 'POST', directory: options.directory,
    body: input, retry: WRITE_RETRY, cache: 'none', response: { kind: 'void' }, ...signal(options),
  })
}
