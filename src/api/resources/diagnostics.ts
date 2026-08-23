import { decodeGlobalHealth, decodeSidecarDiagnostics } from '../codecs'
import type { GlobalHealth, SidecarDiagnostics } from '../contracts'
import { request } from '../transport'
import type { RequestOptions } from './sessions'
import { READ_RETRY } from './policies'

function signal(options: RequestOptions): { signal?: AbortSignal } { return options.signal === undefined ? {} : { signal: options.signal } }

export function getSidecarHealth(options: RequestOptions = {}): Promise<SidecarDiagnostics> {
  return request({ path: '/slimapi/health', method: 'GET', retry: READ_RETRY, cache: 'none', response: { kind: 'json', decode: decodeSidecarDiagnostics }, ...signal(options) })
}

export function getGlobalHealth(options: RequestOptions = {}): Promise<GlobalHealth> {
  return request({ path: '/slimapi/global/health', method: 'GET', retry: READ_RETRY, cache: 'none', response: { kind: 'json', decode: decodeGlobalHealth }, ...signal(options) })
}
