import { decodeActionCatalog, decodeActionResult } from '../codecs'
import type { ActionCatalog, ActionResult, JsonObject } from '../contracts'
import { request } from '../transport'
import type { RequestOptions } from './sessions'
import { READ_RETRY, WRITE_RETRY } from './policies'
import { requiredID } from './query'

function signal(options: RequestOptions): { signal?: AbortSignal } { return options.signal === undefined ? {} : { signal: options.signal } }

export function getActions(options: RequestOptions = {}): Promise<ActionCatalog> {
  return request({ path: '/slimapi/actions', method: 'GET', retry: READ_RETRY, cache: 'none', response: { kind: 'json', decode: decodeActionCatalog }, ...signal(options) })
}

export function invokeAction(name: string, input: JsonObject = {}, options: RequestOptions = {}): Promise<ActionResult> {
  return request({ path: `/slimapi/actions/${requiredID(name, 'action name')}`, method: 'POST', body: input, retry: WRITE_RETRY, cache: 'none', response: { kind: 'json', decode: decodeActionResult }, ...signal(options) })
}
