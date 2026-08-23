/**
 * project 收藏（docs/archive/m4-plan.md §2 M4A，D11；ocdroid WorkdirPrefs.kt 模式）：
 * - localStorage `oc-webui:project-favorites`，存储**原始路径**数组（API 扇出与
 *   显示需要原始形态）；
 * - MRU 语义：toggle 已收藏 → 移除；toggle 未收藏 → 头插为最近使用；
 * - 去重按 normalize 键 `trim().trim('/')`（仅比较用，不改变存储值）；
 * - 上限 30，超限丢弃尾部。
 *
 * 模块级单一状态源（多组件共享同一收藏视图：DirectorySwitcher 星标与 Sidebar
 * projects 区同步）；JSON 解析失败/类型不符 → 视为无数据（空态）。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'

const STORAGE_KEY = 'oc-webui:project-favorites'
const MAX_FAVORITES = 30

/** 比较键：`' /a/b '` → `'a/b'`（去首尾空白与首尾斜杠）；空串/纯斜杠 → `''`（root）。 */
export function normalizeDirKey(dir: string): string {
  // 注意：String#trim 不接受参数（`trim('/')` 只是普通 trim），故用正则去斜杠。
  return dir.trim().replace(/^\/+|\/+$/g, '')
}

function loadRaw(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === null) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    // 只接受字符串元素；按首次出现去重（normalize 键比较）。
    const seen = new Set<string>()
    const items: string[] = []
    for (const v of parsed) {
      if (typeof v !== 'string') continue
      const key = normalizeDirKey(v)
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      items.push(v)
    }
    return items.slice(0, MAX_FAVORITES)
  } catch {
    return [] // JSON 损坏 / localStorage 不可用（隐私模式等）→ 空态
  }
}

function persist(items: string[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
  } catch {
    // 写失败（配额/隐私模式）不影响内存态。
  }
}

/** 当前收藏原始路径（MRU 序：头 = 最近 toggle）。 */
const favorites: Ref<string[]> = ref(loadRaw())

/** normalize 键集合（O(1) isFavorite）。 */
const favoriteKeys: ComputedRef<Set<string>> = computed(
  () => new Set(favorites.value.map(normalizeDirKey)),
)

function isFavorite(dir: string): boolean {
  return favoriteKeys.value.has(normalizeDirKey(dir))
}

/** toggle：未收藏 → MRU 头插；已收藏 → 移除。空串/纯斜杠忽略。 */
function toggleFavorite(dir: string): void {
  const key = normalizeDirKey(dir)
  if (key === '') return
  const next = isFavorite(dir)
    ? favorites.value.filter((f) => normalizeDirKey(f) !== key)
    : [dir, ...favorites.value]
  favorites.value = next.slice(0, MAX_FAVORITES)
  persist(favorites.value)
}

/** 幂等添加：已收藏时保持原顺序，不得像 toggle 一样反向移除。 */
function addFavorite(dir: string): void {
  const key = normalizeDirKey(dir)
  if (key === '' || favoriteKeys.value.has(key)) return
  const original = dir.trim()
  favorites.value = [original, ...favorites.value].slice(0, MAX_FAVORITES)
  persist(favorites.value)
}

export interface UseProjectFavoritesReturn {
  favorites: Ref<string[]>
  favoriteKeys: ComputedRef<Set<string>>
  isFavorite(dir: string): boolean
  addFavorite(dir: string): void
  toggleFavorite(dir: string): void
}

export function useProjectFavorites(): UseProjectFavoritesReturn {
  return { favorites, favoriteKeys, isFavorite, addFavorite, toggleFavorite }
}

/** 测试钩子：模块单例状态重置为 storage 当前内容（模拟冷启动重读）。 */
export function __resetFavoritesFromStorage(): void {
  favorites.value = loadRaw()
}
