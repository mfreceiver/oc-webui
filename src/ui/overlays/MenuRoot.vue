<script setup lang="ts">
// v5 原语：菜单容器（role=menu），基于 PopoverRoot 浮层。
// 键盘语义（在 menu 容器 keydown 统一处理，preventDefault 后自管，浏览器一致）：
// - ArrowUp/ArrowDown：在 [role=menuitem]:not([disabled]) 间循环聚焦（越界回绕）；
// - Home/End：首/末项；
// - Enter/Space：激活当前聚焦的 menuitem（显式 preventDefault + click，
//   抑制按钮原生默认激活，避免真实浏览器双触发）。
// 打开时自动聚焦第一个可用项。
import { nextTick, onMounted, ref, watch } from 'vue'
import PopoverRoot from './PopoverRoot.vue'

const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

const menuEl = ref<HTMLDivElement | null>(null)

function enabledItems(): HTMLElement[] {
  const root = menuEl.value
  if (!root) return []
  return Array.from(root.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'))
}

function focusFirst(): void {
  const first = enabledItems()[0]
  first?.focus()
}

watch(
  () => props.open,
  async (open) => {
    if (open) {
      await nextTick()
      focusFirst()
    }
  },
)

onMounted(() => {
  if (props.open) focusFirst()
})

function onKeydown(event: KeyboardEvent): void {
  const list = enabledItems()
  if (list.length === 0) return
  const current = list.findIndex((item) => item === document.activeElement)

  switch (event.key) {
    case 'ArrowDown': {
      event.preventDefault()
      const next = current === -1 ? 0 : (current + 1) % list.length
      const item = list[next]
      item?.focus()
      break
    }
    case 'ArrowUp': {
      event.preventDefault()
      const next = current === -1 ? list.length - 1 : (current - 1 + list.length) % list.length
      const item = list[next]
      item?.focus()
      break
    }
    case 'Home': {
      event.preventDefault()
      list[0]?.focus()
      break
    }
    case 'End': {
      event.preventDefault()
      const last = list[list.length - 1]
      last?.focus()
      break
    }
    case 'Enter':
    case ' ': {
      event.preventDefault()
      const active = document.activeElement
      if (active instanceof HTMLElement && active.matches('[role="menuitem"]')) {
        active.click()
      }
      break
    }
    default:
      break
  }
}
</script>

<template>
  <PopoverRoot :open="open" placement="bottom-start" @update:open="emit('update:open', $event)">
    <template #trigger>
      <slot name="trigger" />
    </template>
    <div
      ref="menuEl"
      class="menu-root"
      role="menu"
      data-testid="menu-root"
      @keydown="onKeydown"
    >
      <slot />
    </div>
  </PopoverRoot>
</template>

<style scoped>
.menu-root {
  display: grid;
  gap: var(--sp-1);
  min-width: 180px;
  /* 限宽防长描述单行撑爆（grid max-content 会让 abspos panel shrink-to-fit
     取到近视口宽，夹紧后脱离 trigger 对齐）；限宽后描述换行，菜单保持紧凑 */
  max-width: 420px;
  /* 限高内滚：长 model 列表原本把 panel 撑到 ~100vh，PopoverRoot 的
     flip-block 要求翻转后「完整可见」才采纳——两侧都放不下时 flip 被拒绝，
     panel 停在 anchor 下方、底部被移动端键盘/屏幕边遮挡。限到 60vh/480px
     后上下两侧都容纳得下，flip 生效方向合理；超出部分在菜单内部滚动。 */
  max-height: min(60vh, 480px);
  overflow-y: auto;
}
</style>
