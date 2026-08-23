import type { MarkdownIt } from 'markdown-it'
import { escapeHtml } from './fences'

const WHITESPACE_OR_CONTROL =
  /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u2060\ufeff]/g
const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/
const FILE_RAW_PATH = '/slimapi/file/raw'

export function fileLinksEnabled(): boolean {
  return import.meta.env.VITE_ENABLE_FILE_LINKS === 'true'
}

function schemeAfterNormalization(url: string): string | null {
  let normalized = url
  try {
    normalized = decodeURIComponent(url)
  } catch {
    // Keep malformed percent sequences raw and fail them through the regular scheme policy.
  }
  const match = SCHEME_RE.exec(normalized.replace(WHITESPACE_OR_CONTROL, ''))
  return match?.[1]?.toLowerCase() ?? null
}

function removeDotSegments(path: string): string {
  const segments: string[] = []
  for (const segment of path.replace(/\\/g, '/').split('/')) {
    if (segment === '.') continue
    if (segment === '..') {
      if (segments.length > 1) segments.pop()
      continue
    }
    segments.push(segment)
  }
  const joined = segments.join('/')
  return joined.startsWith('/') ? joined : `/${joined}`
}

function passesFileContentGate(
  pathname: string,
  params: URLSearchParams,
  sameOrigin: boolean,
): boolean {
  if (!fileLinksEnabled() || pathname !== FILE_RAW_PATH || !sameOrigin) return false
  if (params.get('v') !== '4') return false
  const directory = params.get('directory')
  const path = params.get('path')
  if (directory === null || directory === '' || path === null || path === '') return false
  if (path.includes('\\') || path.startsWith('/')) return false
  return !path.split('/').some((segment) => segment === '.' || segment === '..')
}

function isAllowedFileContentLink(url: string): boolean {
  const withoutFragment = url.split('#')[0] ?? ''
  const queryIndex = withoutFragment.indexOf('?')
  const rawPath = queryIndex === -1 ? withoutFragment : withoutFragment.slice(0, queryIndex)
  let decodedPath = rawPath
  try {
    decodedPath = decodeURIComponent(rawPath)
  } catch {
    // Keep malformed percent sequences raw.
  }
  const compactPath = `/${decodedPath.replace(WHITESPACE_OR_CONTROL, '').replace(/^\/+/, '')}`
  const normalizedPath = removeDotSegments(compactPath)
  if (normalizedPath !== FILE_RAW_PATH || queryIndex === -1) return false
  return passesFileContentGate(
    normalizedPath,
    new URLSearchParams(withoutFragment.slice(queryIndex + 1)),
    true,
  )
}

function currentOriginBase(): string | undefined {
  if (typeof document === 'undefined' || !document.location) return undefined
  return document.location.href
}

function probeFileEndpointDetail(url: string): {
  normalized: string
  params: URLSearchParams
  sameOrigin: boolean
} | null {
  const base = currentOriginBase()
  let parsed: URL
  try {
    parsed = base === undefined ? new URL(url) : new URL(url, base)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  let pathname = parsed.pathname
  try {
    pathname = decodeURIComponent(pathname)
  } catch {
    // Keep malformed percent sequences raw.
  }
  const normalized = removeDotSegments(
    `/${pathname.replace(WHITESPACE_OR_CONTROL, '').replace(/^\/+/, '')}`,
  )
  const lowered = normalized.toLowerCase()
  if (lowered !== '/slimapi/file' && !lowered.startsWith('/slimapi/file/')) return null
  const sameOrigin = base !== undefined && parsed.origin === new URL(base).origin
  return { normalized, params: parsed.searchParams, sameOrigin }
}

function fileEndpointProbe(url: string): boolean | null {
  const detail = probeFileEndpointDetail(url)
  return detail === null
    ? null
    : passesFileContentGate(detail.normalized, detail.params, detail.sameOrigin)
}

export function installLinks(markdown: MarkdownIt): void {
  markdown.disable(['image'])
  markdown.renderer.rules.image = (tokens, index) => {
    const token = tokens[index]
    return token === undefined ? '' : escapeHtml(token.content)
  }

  markdown.validateLink = (url: string): boolean => {
    const endpointVerdict = fileEndpointProbe(url)
    if (endpointVerdict !== null) return endpointVerdict
    const scheme = schemeAfterNormalization(url)
    if (scheme !== null) return scheme === 'http' || scheme === 'https'

    let path = url
    try {
      path = decodeURIComponent(url)
    } catch {
      // Keep malformed percent sequences raw.
    }
    const compact = `/${path.replace(WHITESPACE_OR_CONTROL, '').replace(/^\/+/, '')}`.toLowerCase()
    const normalized = removeDotSegments(compact)
    const familyPath = removeDotSegments(compact.split('?')[0] ?? '')
    if (familyPath === '/slimapi/file' || familyPath.startsWith('/slimapi/file/')) {
      return isAllowedFileContentLink(url)
    }
    return !compact.startsWith('/file') && !normalized.startsWith('/file')
  }

  markdown.renderer.rules.link_open = (tokens, index, options, _environment, self) => {
    const token = tokens[index]
    if (token === undefined) return ''
    const href = token.attrGet('href')
    if (typeof href === 'string' && href !== '') {
      const detail = probeFileEndpointDetail(href)
      if (
        detail !== null
        && passesFileContentGate(detail.normalized, detail.params, detail.sameOrigin)
      ) {
        const path = detail.params.get('path')
        if (path !== null && path !== '') {
          token.attrSet('href', '#')
          token.attrSet('data-file-path', path)
        }
      }
    }
    return self.renderToken(tokens, index, options)
  }
}
