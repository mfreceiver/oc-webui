/**
 * 相对时间格式化（m4-plan §2 M4A）：递增粒度——
 * 刚刚 / N 分钟前 / N 小时前 / 昨天 / M-D（≤7 天）/ YYYY-M-D（>7 天绝对）。
 * 纯函数（now 可注入），60s 粒度刷新由调用方驱动（Sidebar nowTick）。
 */

function toTs(v: string | number | Date | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null
  if (v instanceof Date) {
    const t = v.getTime()
    return Number.isNaN(t) ? null : t
  }
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : t
}

/** 两时间戳的本地日历日差（a 日 - b 日；DST 安全：按 Y/M/D 投影到 UTC 再差）。 */
function calendarDaysBetween(a: number, b: number): number {
  const da = new Date(a)
  const db = new Date(b)
  const ua = Date.UTC(da.getFullYear(), da.getMonth(), da.getDate())
  const ub = Date.UTC(db.getFullYear(), db.getMonth(), db.getDate())
  return Math.round((ua - ub) / 86_400_000)
}

/** 无效/缺失输入返回 '—'（与 SessionList.relTime 既有语义一致）。 */
export function formatRelativeTime(
  ts: string | number | Date | null | undefined,
  now: string | number | Date = Date.now(),
): string {
  const t = toTs(ts)
  if (t === null) return '—'
  const n = toTs(now) ?? Date.now()
  const diff = n - t
  // 轻微未来（时钟偏移）按刚刚处理
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  const d = new Date(t)
  const days = calendarDaysBetween(n, t)
  if (days === 1) return '昨天'
  const md = `${d.getMonth() + 1}-${d.getDate()}`
  if (days <= 7) return md
  return `${d.getFullYear()}-${md}`
}
