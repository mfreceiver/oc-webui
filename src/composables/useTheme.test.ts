import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initTheme, useTheme } from './useTheme'

/**
 * 审计② / R2.1：主题偏好三态 + 持久化 + 系统跟随 + 隐私模式降级。
 * 覆盖路径：
 * 1. 默认 auto → data-theme 写解析值（系统浅色 → light）
 * 2. set('dark') → data-theme=dark + localStorage 持久化
 * 3. auto + 系统切深色 → matchMedia change 重应用为 dark
 * 4. 持久化值非法 → 回退 auto
 * 5. toggle 循环 auto→light→dark→auto
 * 6. set 时 localStorage 抛异常（隐私模式）→ 不崩溃
 */
const KEY = 'oc-webui:theme'
let systemDark = false
const systemListeners = new Set<(event: MediaQueryListEvent) => void>()
const systemQuery = {
  get matches() {
    return systemDark
  },
  media: '(prefers-color-scheme: dark)',
  onchange: null,
  addEventListener: vi.fn(
    (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      systemListeners.add(listener)
    },
  ),
  removeEventListener: vi.fn(
    (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      systemListeners.delete(listener)
    },
  ),
  addListener: vi.fn(),
  removeListener: vi.fn(),
  dispatchEvent: vi.fn(() => true),
} as unknown as MediaQueryList

vi.stubGlobal('matchMedia', vi.fn(() => systemQuery))

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.style.removeProperty('color-scheme')
  systemDark = false
  initTheme()
})

describe('useTheme（审计②：激活显式深色块）', () => {
  it('默认 auto：data-theme=解析值（系统浅色→light）', () => {
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('set("dark")：写 data-theme=dark 并持久化', () => {
    const { set } = useTheme()
    set('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem(KEY)).toBe('dark')
  })

  it('auto+系统深色：解析为 dark', () => {
    systemDark = true
    for (const listener of systemListeners) {
      listener({ matches: true } as MediaQueryListEvent)
    }
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('持久化值非法 → 回退 auto', () => {
    localStorage.setItem(KEY, 'blue')
    initTheme()
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('toggle 循环 auto→light→dark→auto', () => {
    const { preference, toggle } = useTheme()
    expect(preference.value).toBe('auto')
    toggle()
    expect(preference.value).toBe('light')
    toggle()
    expect(preference.value).toBe('dark')
    toggle()
    expect(preference.value).toBe('auto')
  })

  it('set 时 localStorage 抛异常不崩溃（隐私模式）', () => {
    const spy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error()
      })
    const { set } = useTheme()
    expect(() => set('dark')).not.toThrow()
    expect(document.documentElement.dataset.theme).toBe('dark')
    spy.mockRestore()
  })
})
