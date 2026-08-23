import { decodeDirectories, decodeFileEntries } from '../codecs'
import type { DirectoriesResult, FileEntry, QueryEntry } from '../contracts'
import { request } from '../transport'
import type { DirectoryRequestOptions, RequestOptions } from './sessions'
import { READ_RETRY } from './policies'
import { addQuery } from './query'

function signal(options: RequestOptions): { signal?: AbortSignal } {
  return options.signal === undefined ? {} : { signal: options.signal }
}

/** GET directory-consuming file listing (§5.1/§10.1). */
export function listFiles(path: string | undefined, options: DirectoryRequestOptions): Promise<FileEntry[]> {
  const query: QueryEntry[] = []
  addQuery(query, 'path', path)
  return request({ path: '/slimapi/file', method: 'GET', query, directory: options.directory, retry: READ_RETRY, cache: 'none', response: { kind: 'json', decode: decodeFileEntries }, ...signal(options) })
}

/** GET discovered directories (§5.1). */
export function listDirectories(options: RequestOptions = {}): Promise<DirectoriesResult> {
  return request({ path: '/slimapi/directories', method: 'GET', retry: READ_RETRY, cache: 'none', response: { kind: 'json', decode: decodeDirectories }, ...signal(options) })
}

function assertSafePath(path: string): string {
  if (path === '' || path.startsWith('/') || path.includes('\\') || path.split('/').some((part) => part === '.' || part === '..')) {
    throw new TypeError('path 须为安全的非空相对路径')
  }
  return path
}

/** GET raw file bytes; one-shot Response deliberately bypasses client ETag cache (§19). */
export function getFileRaw(path: string, options: DirectoryRequestOptions): Promise<Response> {
  return request({ path: '/slimapi/file/raw', method: 'GET', query: [['path', assertSafePath(path)]], directory: options.directory, retry: READ_RETRY, cache: 'none', response: { kind: 'raw' }, ...signal(options) })
}
