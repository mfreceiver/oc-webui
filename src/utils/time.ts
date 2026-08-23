/**
 * 相对时间格式化（docs/archive/m4-plan.md §2 M4A）：递增粒度——
 * 刚刚 / N 分钟前 / N 小时前 / 昨天 / M-D（≤7 天）/ YYYY-M-D（>7 天绝对）。
 * 纯函数（now 可注入），60s 粒度刷新由调用方驱动（Sidebar nowTick）。
 */

/**
 * 时间戳归一：string | number | Date → epoch 毫秒；缺失/空串/非法 → null。
 * wire v4 sessions `time.updated` 为 epoch 毫秒**数字**（实测
 * `{"updated":1787233344774}`）；ISO 字符串与纯数字字符串（epoch 毫秒，
 * 与 ChatView isoOfValue 同规——Date.parse 不认裸数字串）均容忍。
 */
export function toTs(v: string | number | Date | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null
  if (v instanceof Date) {
    const t = v.getTime()
    return Number.isNaN(t) ? null : t
  }
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  // 纯数字字符串按 epoch 毫秒解析（上游旧形状容忍），其余走 Date.parse（ISO）。
  if (/^\d+$/.test(v)) {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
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

/** 无效/缺失输入返回 '-'（与 SessionList.relTime 既有语义一致）。 */
export function formatRelativeTime(
  ts: string | number | Date | null | undefined,
  now: string | number | Date = Date.now(),
): string {
  const t = toTs(ts)
  if (t === null) return '-'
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

/**
 * 紧凑相对时间（左栏会话行等窄空间）：N sec / N min / N hr / N day
 * （英文紧凑单位，与格式非中文区域保持一致），
 * >30 天回退 YYYY-M-D 绝对日期。
 */
export function formatCompactRelative(
  ts: string | number | Date | null | undefined,
  now: string | number | Date = Date.now(),
): string {
  const t = toTs(ts)
  if (t === null) return '-'
  const n = toTs(now) ?? Date.now()
  const diff = n - t
  if (diff < 60_000) return `${Math.max(1, Math.floor(Math.max(diff, 0) / 1000))} sec`
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} hr`
  const days = calendarDaysBetween(n, t)
  if (days <= 30) return `${days} day`
  const d = new Date(t)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}
