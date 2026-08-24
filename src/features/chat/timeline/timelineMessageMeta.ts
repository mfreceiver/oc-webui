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

/** ≥10s：向上入到整秒，xxhxxmxxs 形式（零头高位单位省略，中段补零）。 */
function formatHms(elapsed: number): string {
  const totalSeconds = Math.ceil(elapsed / 1_000)
  const hours = Math.floor(totalSeconds / 3_600)
  const minutes = Math.floor((totalSeconds % 3_600) / 60)
  const seconds = totalSeconds % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  if (hours > 0) return `${hours}h${mm}m${ss}s`
  if (minutes > 0) return `${minutes}m${ss}s`
  return `${seconds}s`
}

export function formatMessageDuration(info: MessageInfo): string | null {
  const completed = info.time.completed
  if (completed === undefined) return null
  const elapsed = completed - info.time.created
  if (!Number.isFinite(elapsed) || elapsed < 0) return null
  if (elapsed < 1_000) return `${Math.round(elapsed)}ms`
  if (elapsed < 10_000) return `${compactDecimal(elapsed / 1_000)}s`
  return formatHms(elapsed)
}
