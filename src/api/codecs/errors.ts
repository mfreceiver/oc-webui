import type { GlobalErrorProperties, SessionDigestProperties, SessionLastError } from '../contracts'
import type { EndpointContext } from '../transport'
import { boolean, decodeFailure, integer, nonEmptyString, record } from './core'

function optionalNonEmpty(source: Record<string, unknown>, key: string, endpoint: EndpointContext): string | undefined {
  if (!(key in source)) return undefined
  return nonEmptyString(source[key], endpoint, `${key} must be a non-empty string`)
}

function errorProperties(value: unknown, endpoint: EndpointContext): SessionLastError {
  const source = record(value, endpoint, 'error properties must be an object')
  const at = integer(source['at'], endpoint, 'error.at must be an integer')
  if (at < 0) throw decodeFailure(endpoint, 'error.at must be non-negative')
  const result: SessionLastError = {
    name: nonEmptyString(source['name'], endpoint, 'error.name must be a non-empty string'),
    message: nonEmptyString(source['message'], endpoint, 'error.message must be a non-empty string'),
    at,
    code: nonEmptyString(source['code'], endpoint, 'error.code must be a non-empty string'),
  }
  const provider = optionalNonEmpty(source, 'provider', endpoint)
  const model = optionalNonEmpty(source, 'model', endpoint)
  if (provider !== undefined) result.provider = provider
  if (model !== undefined) result.model = model
  if ('retryAfter' in source) {
    const retryAfter = integer(source['retryAfter'], endpoint, 'error.retryAfter must be an integer')
    if (retryAfter < 1 || retryAfter > 86_400) throw decodeFailure(endpoint, 'error.retryAfter must be from 1 through 86400')
    result.retryAfter = retryAfter
  }
  if ('quotaResetAt' in source) {
    const reset = source['quotaResetAt']
    if ((typeof reset !== 'number' || !Number.isFinite(reset)) && (typeof reset !== 'string' || reset === '')) {
      throw decodeFailure(endpoint, 'error.quotaResetAt must be a finite number or non-empty string')
    }
    result.quotaResetAt = reset as number | string
  }
  return result
}

export function decodeSessionLastError(value: unknown, endpoint: EndpointContext): SessionLastError {
  return errorProperties(value, endpoint)
}

export function decodeGlobalErrorProperties(value: unknown, endpoint: EndpointContext): GlobalErrorProperties {
  const source = record(value, endpoint, 'global error must be an object')
  const result: GlobalErrorProperties = errorProperties(source, endpoint)
  const directory = optionalNonEmpty(source, 'directory', endpoint)
  if (directory !== undefined) result.directory = directory
  return result
}

export function decodeSessionDigestProperties(value: unknown, endpoint: EndpointContext): SessionDigestProperties {
  const source = record(value, endpoint, 'session digest must be an object')
  const result: SessionDigestProperties = {
    sessionID: nonEmptyString(source['sessionID'], endpoint, 'session.digest.sessionID must be a non-empty string'),
    directory: nonEmptyString(source['directory'], endpoint, 'session.digest.directory must be a non-empty string'),
  }
  if ('deleted' in source) result.deleted = boolean(source['deleted'], endpoint, 'session.digest.deleted must be boolean')
  if (source['lastError'] === null) result.lastError = null
  else if ('lastError' in source) result.lastError = errorProperties(source['lastError'], endpoint)
  return result
}
