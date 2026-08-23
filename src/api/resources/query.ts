import type { QueryEntry } from '../contracts'

export function addQuery(
  query: QueryEntry[],
  name: string,
  value: string | number | undefined,
): void {
  if (value !== undefined) query.push([name, String(value)])
}

export function requiredID(value: string, name: string): string {
  const trimmed = value.trim()
  if (trimmed === '') throw new TypeError(`${name} 不得为空`)
  return encodeURIComponent(trimmed)
}
