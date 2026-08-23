import { decodeAgents, decodeCommands, decodeProviders } from '../codecs'
import type { AgentEntry, CommandEntry, ProvidersResult } from '../contracts'
import { request } from '../transport'
import type { RequestOptions } from './sessions'
import { READ_RETRY } from './policies'

function signal(options: RequestOptions): { signal?: AbortSignal } { return options.signal === undefined ? {} : { signal: options.signal } }

export function listAgents(options: RequestOptions = {}): Promise<AgentEntry[]> {
  return request({ path: '/slimapi/agent', method: 'GET', retry: READ_RETRY, cache: 'etag', response: { kind: 'json', decode: decodeAgents }, ...signal(options) })
}

export function listCommands(options: RequestOptions = {}): Promise<CommandEntry[]> {
  return request({ path: '/slimapi/command', method: 'GET', retry: READ_RETRY, cache: 'etag', response: { kind: 'json', decode: decodeCommands }, ...signal(options) })
}

export function getProviders(options: RequestOptions = {}): Promise<ProvidersResult> {
  return request({ path: '/slimapi/config/providers', method: 'GET', retry: READ_RETRY, cache: 'etag', response: { kind: 'json', decode: decodeProviders }, ...signal(options) })
}
