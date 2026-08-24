<script setup lang="ts">
import { computed } from 'vue'
import { useTheme, type ThemePreference } from '../../composables/useTheme'
import { IconThemeAuto, IconThemeDark, IconThemeLight } from '../chat/icons'

/* 主题切换（自 ConnectionDiagnostics 迁入，归入「系统设置」段）：
   auto→light→dark 循环，图标随偏好轮换。 */
const { preference, toggle } = useTheme()
const THEME_LABELS: Record<ThemePreference, string> = {
  auto: '跟随系统',
  light: '浅色',
  dark: '深色',
}
const themeLabel = computed(() => THEME_LABELS[preference.value])
const themeNextLabel = computed(() =>
  preference.value === 'auto' ? '切换到浅色' : preference.value === 'light' ? '切换到深色' : '恢复跟随系统',
)
const THEME_ICONS: Record<ThemePreference, typeof IconThemeAuto> = {
  auto: IconThemeAuto,
  light: IconThemeLight,
  dark: IconThemeDark,
}
const themeIcon = computed(() => THEME_ICONS[preference.value])
</script>

<template>
  <section data-testid="system-settings" class="system-settings">
    <h3>系统设置</h3>
    <div class="system-settings__grid">
      <span>主题</span>
      <strong class="truncate-single">
        <button
          type="button"
          class="system-settings__theme-toggle"
          data-testid="connection-theme-toggle"
          :title="themeNextLabel"
          :aria-label="`主题：${themeLabel}（${themeNextLabel}）`"
          @click="toggle"
        >
          <component :is="themeIcon" :size="16" />
          <span>{{ themeLabel }}</span>
        </button>
      </strong>
    </div>
  </section>
</template>

<style scoped>
.system-settings {
  margin-top: var(--sp-2);
  padding-top: var(--sp-2);
  border-top: 1px solid var(--outline-variant);
}

.system-settings h3 {
  margin: 0 0 var(--sp-3);
  color: var(--on-surface);
  font-size: var(--fs-small);
}

.system-settings__grid {
  display: grid;
  grid-template-columns: minmax(5rem, auto) minmax(0, 1fr);
  gap: var(--sp-2) var(--sp-3);
  align-items: baseline;
  font-size: var(--fs-small);
}

.system-settings__grid > span {
  color: var(--on-surface-variant);
}

/* 主题切换行内按钮：贴合 grid 语境的小型文本按钮 */
.system-settings__theme-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  padding: 2px var(--sp-1);
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--on-surface);
  font-size: inherit;
  font-weight: inherit;
  cursor: pointer;
}

.system-settings__theme-toggle:hover {
  background: var(--surface-c-high);
}

.system-settings__theme-toggle:focus-visible {
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}
</style>
