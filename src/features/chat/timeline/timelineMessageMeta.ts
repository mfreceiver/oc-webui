import type { MessageInfo } from '../../../api/contracts'

function compactDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/, '')
}

export function formatMessageTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return ''
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp))
}

export function formatMessageDuration(info: MessageInfo): string | null {
  const completed = info.time.completed
  if (completed === undefined) return null
  const elapsed = completed - info.time.created
  if (!Number.isFinite(elapsed) || elapsed < 0) return null
  if (elapsed < 1_000) return `${Math.round(elapsed)}ms`
  if (elapsed < 60_000) return `${compactDecimal(elapsed / 1_000)}s`
  if (elapsed < 3_600_000) return `${compactDecimal(elapsed / 60_000)}m`
  return `${compactDecimal(elapsed / 3_600_000)}h`
}
