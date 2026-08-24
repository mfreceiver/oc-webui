import { ApiError, type EndpointContext } from '../transport'
import type { JsonObject, JsonValue } from '../contracts'

/** Runtime decoder boundary used by transport; consumers receive typed data only (§1). */
export type Decoder<T> = (value: unknown, endpoint: EndpointContext) => T

export function decodeFailure(endpoint: EndpointContext, issue: string): ApiError {
  return new ApiError({ kind: 'decode', endpoint, issue })
}

export function record(value: unknown, endpoint: EndpointContext, issue: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw decodeFailure(endpoint, issue)
  }
  return value as Record<string, unknown>
}

export function array(value: unknown, endpoint: EndpointContext, issue: string): unknown[] {
  if (!Array.isArray(value)) throw decodeFailure(endpoint, issue)
  return value
}

export function string(value: unknown, endpoint: EndpointContext, issue: string): string {
  if (typeof value !== 'string') throw decodeFailure(endpoint, issue)
  return value
}

export function nonEmptyString(value: unknown, endpoint: EndpointContext, issue: string): string {
  const decoded = string(value, endpoint, issue)
  if (decoded === '') throw decodeFailure(endpoint, issue)
  return decoded
}

export function boolean(value: unknown, endpoint: EndpointContext, issue: string): boolean {
  if (typeof value !== 'boolean') throw decodeFailure(endpoint, issue)
  return value
}

export function finiteNumber(value: unknown, endpoint: EndpointContext, issue: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw decodeFailure(endpoint, issue)
  return value
}

export function integer(value: unknown, endpoint: EndpointContext, issue: string): number {
  const decoded = finiteNumber(value, endpoint, issue)
  if (!Number.isInteger(decoded)) throw decodeFailure(endpoint, issue)
  return decoded
}

export function nullable<T>(value: unknown, decode: (value: unknown) => T): T | null {
  return value === null ? null : decode(value)
}

export function optionalString(
  source: Record<string, unknown>,
  key: string,
  endpoint: EndpointContext,
  issue: string,
): string | undefined {
  if (!(key in source) || source[key] === null) return undefined
  return string(source[key], endpoint, issue)
}

export function stringArray(value: unknown, endpoint: EndpointContext, issue: string): string[] {
  return array(value, endpoint, issue).map((item) => string(item, endpoint, issue))
}

export function jsonValue(value: unknown, endpoint: EndpointContext, issue: string): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (Array.isArray(value)) return value.map((item) => jsonValue(item, endpoint, issue))
  return jsonObject(value, endpoint, issue)
}

export function jsonObject(value: unknown, endpoint: EndpointContext, issue: string): JsonObject {
  const source = record(value, endpoint, issue)
  return Object.fromEntries(
    Object.entries(source).map(([key, child]) => [key, jsonValue(child, endpoint, issue)]),
  )
}
