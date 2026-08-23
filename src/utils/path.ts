/**
 * 目录路径工具（docs/archive/m4-plan.md §2 M4A，D10）：
 * - dirBasename：显示名 = 最后非空段（ocdroid WorkdirPaths.kt:116 workdirBasename 模式）；
 * - disambiguateByParent：重名消歧——仅 basename 重复的目录附加父路径段。
 */

/** `/a/b/c` → `c`；`/a/b/` → `b`；根（`/`、`//`、``）→ `/`。 */
export function dirBasename(dir: string): string {
  const segs = dir.split('/').filter(Boolean)
  return segs.at(-1) ?? '/'
}

/**
 * 批量消歧：唯一 basename 原样返回；重名项附父段（`/a/proj`+`/b/proj` →
 * `a/proj`/`b/proj`）。父级是根的重名项加前导斜杠（`/proj`）区分。
 * 返回数组与入参按索引对齐。同名父段再碰撞（`/x/a/proj` vs `/y/a/proj`）
 * 不再向上递归——MVP 单层消歧。
 */
export function disambiguateByParent(dirs: string[]): string[] {
  const bases = dirs.map(dirBasename)
  const counts = new Map<string, number>()
  for (const b of bases) counts.set(b, (counts.get(b) ?? 0) + 1)
  return dirs.map((dir, i) => {
    const base = bases[i]
    if (base === undefined) return '/'
    if ((counts.get(base) ?? 0) <= 1) return base
    const segs = dir.split('/').filter(Boolean)
    if (segs.length >= 2) return `${segs.at(-2) ?? ''}/${base}`
    return `/${base}`
  })
}
