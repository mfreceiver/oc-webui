/** Compact, stable token notation for high-level session figures. */
export function formatTokens(value: number): string {
  if (!Number.isFinite(value)) return '—'

  const absolute = Math.abs(value)
  // Above the exact-integer range, a compact unit can imply false precision
  // (and scaling MAX_VALUE produces a long fractional M value). One-decimal
  // scientific notation stays compact while preserving magnitude honestly.
  if (absolute > Number.MAX_SAFE_INTEGER) return value.toExponential(1)

  let divisor = 1
  let suffix = ''
  if (absolute >= 1_000_000) {
    divisor = 1_000_000
    suffix = 'M'
  } else if (absolute >= 1_000) {
    divisor = 1_000
    suffix = 'k'
  }

  let scaled = value / divisor
  // Avoid a confusing 1000.0k at the rounding boundary.
  if (suffix === 'k' && Math.abs(scaled) >= 999.95) {
    scaled = value / 1_000_000
    suffix = 'M'
  }

  return suffix === '' ? String(value) : `${scaled.toFixed(1)}${suffix}`
}
