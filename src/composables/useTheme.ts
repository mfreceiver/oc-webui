import { ref, type Ref } from 'vue'

/**
 * 主题偏好（审计②「全面整理」）：激活 style.css 既有三块令牌架构中的显式块。
 * - auto（默认）= 跟随系统；light/dark = 显式覆盖（[data-theme] 恒压 media 块）
 * - 持久化 localStorage['oc-webui:theme']（oc-webui: 前缀约定）
 * - localStorage 不可用（隐私模式等）→ 仅会话内生效，不崩溃
 * 已知取舍：CSP 禁 inline script → 首帧空白页背景色可能闪一次
 * （initTheme 在 mount 前同步执行，闪屏仅限空页面背景，内容渲染后无切换）。
 */
export type ThemePreference = 'auto' | 'light' | 'dark'

const STORAGE_KEY = 'oc-webui:theme'
let systemQuery: MediaQueryList | null = null

function readPreference(): ThemePreference {
  try {
    const v = globalThis.localStorage?.getItem(STORAGE_KEY)
    return v === 'light' || v === 'dark' ? v : 'auto'
  } catch {
    return 'auto'
  }
}

const preference: Ref<ThemePreference> = ref('auto')

function getSystemQuery(): MediaQueryList | null {
  if (systemQuery) return systemQuery
  if (typeof globalThis.matchMedia !== 'function') return null
  systemQuery = globalThis.matchMedia('(prefers-color-scheme: dark)')
  systemQuery.addEventListener('change', () => {
    if (preference.value === 'auto') apply()
  })
  return systemQuery
}

function resolvedTheme(): 'light' | 'dark' {
  if (preference.value !== 'auto') return preference.value
  return getSystemQuery()?.matches ? 'dark' : 'light'
}

function apply(): void {
  const resolved = resolvedTheme()
  document.documentElement.dataset.theme = resolved
  document.documentElement.style.colorScheme = resolved
}

/** main.ts 挂载前调用一次。 */
export function initTheme(): void {
  preference.value = readPreference()
  apply()
}

export function useTheme(): {
  preference: Ref<ThemePreference>
  set(p: ThemePreference): void
  toggle(): void
} {
  function set(p: ThemePreference): void {
    preference.value = p
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, p)
    } catch {
      /* 隐私模式：仅会话内生效 */
    }
    apply()
  }
  return {
    preference,
    set,
    toggle: () =>
      set(
        preference.value === 'auto'
          ? 'light'
          : preference.value === 'light'
            ? 'dark'
            : 'auto',
      ),
  }
}
