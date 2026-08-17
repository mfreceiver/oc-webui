import { beforeEach, describe, expect, it } from 'vitest'
import { __resetFavoritesFromStorage, normalizeDirKey, useProjectFavorites } from './useProjectFavorites'

const KEY = 'oc-webui:project-favorites'

/** 模块级单例状态——每个用例重置存储并通过导出的复位钩子重读（模拟冷启动）。 */
function fresh(): ReturnType<typeof useProjectFavorites> {
  const f = useProjectFavorites()
  __resetFavoritesFromStorage()
  return f
}

beforeEach(() => {
  localStorage.clear()
})

describe('useProjectFavorites', () => {
  it('normalizeDirKey：trim + 去首尾斜杠', () => {
    expect(normalizeDirKey(' /a/b ')).toBe('a/b')
    expect(normalizeDirKey('//a//b//')).toBe('a//b')
    expect(normalizeDirKey('/')).toBe('')
    expect(normalizeDirKey('   ')).toBe('')
  })

  it('冷启动读取 localStorage（原始路径数组）', () => {
    localStorage.setItem(KEY, JSON.stringify(['/p/alpha', '/p/beta']))
    const f = fresh()
    expect(f.favorites.value).toEqual(['/p/alpha', '/p/beta'])
    expect([...f.favoriteKeys.value]).toEqual(['p/alpha', 'p/beta'])
  })

  it('toggle 未收藏 → MRU 头插并持久化', () => {
    const f = fresh()
    f.toggleFavorite('/p/alpha')
    f.toggleFavorite('/p/beta')
    expect(f.favorites.value).toEqual(['/p/beta', '/p/alpha'])
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(['/p/beta', '/p/alpha'])
  })

  it('toggle 已收藏 → 移除', () => {
    localStorage.setItem(KEY, JSON.stringify(['/p/alpha', '/p/beta']))
    const f = fresh()
    f.toggleFavorite('/p/alpha')
    expect(f.favorites.value).toEqual(['/p/beta'])
  })

  it('normalize 键去重：同键不同原始形态视为同一收藏（存储保留原值）', () => {
    localStorage.setItem(KEY, JSON.stringify(['/p/alpha']))
    const f = fresh()
    f.toggleFavorite(' /p/alpha/') // 同键 → 移除
    expect(f.favorites.value).toEqual([])
    f.toggleFavorite(' /p/alpha/') // 头插原值
    f.toggleFavorite('/p/alpha') // 同键 → 移除
    expect(f.favorites.value).toEqual([])
  })

  it('isFavorite 按 normalize 键比较', () => {
    localStorage.setItem(KEY, JSON.stringify(['/p/alpha']))
    const f = fresh()
    expect(f.isFavorite('/p/alpha')).toBe(true)
    expect(f.isFavorite('/p/alpha/')).toBe(true)
    expect(f.isFavorite('/p/beta')).toBe(false)
    expect(f.isFavorite('/')).toBe(false)
  })

  it('上限 30：头插超限丢弃尾部（MRU 尾 = 最旧）', () => {
    localStorage.setItem(KEY, JSON.stringify([...Array(30).keys()].map((i) => `/p/d${i}`)))
    const f = fresh()
    f.toggleFavorite('/p/new')
    expect(f.favorites.value).toHaveLength(30)
    expect(f.favorites.value[0]).toBe('/p/new')
    expect(f.favorites.value).not.toContain('/p/d29') // 数组尾部最旧被挤出
    expect(f.favorites.value).toContain('/p/d0')
  })

  it('空串/纯斜杠目录不可收藏', () => {
    const f = fresh()
    f.toggleFavorite('')
    f.toggleFavorite('/')
    f.toggleFavorite('  ')
    expect(f.favorites.value).toEqual([])
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('存储损坏（非 JSON / 非数组 / 混杂元素）→ 空态，仅字符串可用', () => {
    localStorage.setItem(KEY, '{oops')
    expect(fresh().favorites.value).toEqual([])
    localStorage.setItem(KEY, '42')
    expect(fresh().favorites.value).toEqual([])
    localStorage.setItem(KEY, JSON.stringify(['/p/a', 1, null, { x: 1 }, '/p/b', '/p/a']))
    const f = fresh()
    expect(f.favorites.value).toEqual(['/p/a', '/p/b'])
  })
})
