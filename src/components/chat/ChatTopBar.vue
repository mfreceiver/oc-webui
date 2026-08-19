<script setup lang="ts">
/**
 * 中栏顶栏（redesign §3.2 ChatTopBar）：48px 高、1px outlineVariant 底边。
 * 左区：☰（仅 one 档，打开左栏抽屉）；中区：会话标题（14px/600）+ 副标题
 * （目录 basename + 连接状态点）；右区：会话信息（two/one 档打开右栏抽屉）。
 * 图标体系见 ./icons.ts（内联 SVG，零依赖）。
 */
import { IconInfo, IconMenu } from './icons'

defineProps<{
  /** 会话标题（title ?? id 前 8 位，由父级算好）。 */
  title: string
  /** 悬停完整标题（tooltip；缺省 = title）。无 sessionTitle 回退 id 前 8 位展示时，
   *  由父级传入完整会话 id（旧行为 MessageView message-sid :title="sessionId" 等价迁移）。 */
  fullTitle?: string
  /** 副标题（目录 basename）。 */
  subtitle?: string
  /** 控制面 SSE 连接状态（副标题状态点）。 */
  connected?: boolean
  /** one 档：显示左抽屉按钮。 */
  showLeftToggle?: boolean
  /** two/one 档：显示右抽屉按钮。 */
  showRightToggle?: boolean
}>()

const emit = defineEmits<{
  toggleLeft: []
  toggleRight: []
}>()
</script>

<template>
  <header class="chat-topbar" data-testid="chat-topbar">
    <div class="chat-topbar__left">
      <button
        v-if="showLeftToggle"
        type="button"
        class="chat-topbar__btn"
        data-testid="chat-topbar-left"
        aria-label="打开左栏"
        @click="emit('toggleLeft')"
      >
        <IconMenu :size="18" />
      </button>
    </div>
    <div class="chat-topbar__center">
      <span class="chat-topbar__title" data-testid="chat-topbar-title" :title="fullTitle ?? title">{{ title }}</span>
      <span v-if="subtitle" class="chat-topbar__subtitle" data-testid="chat-topbar-subtitle">
        <span
          class="chat-topbar__dot"
          :class="connected ? 'chat-topbar__dot--on' : 'chat-topbar__dot--off'"
          aria-hidden="true"
        ></span>
        {{ subtitle }}
      </span>
    </div>
    <div class="chat-topbar__right">
      <button
        v-if="showRightToggle"
        type="button"
        class="chat-topbar__btn"
        data-testid="chat-topbar-right"
        aria-label="会话信息"
        @click="emit('toggleRight')"
      >
        <IconInfo :size="18" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.chat-topbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  height: 48px;
  padding: 0 var(--sp-3);
  border-bottom: 1px solid var(--outline-variant);
  background: var(--bg);
}

.chat-topbar__left,
.chat-topbar__right {
  width: 40px;
  flex: none;
  display: flex;
  align-items: center;
}

.chat-topbar__right {
  justify-content: flex-end;
}

.chat-topbar__center {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 1.2;
}

.chat-topbar__title {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-body);
  font-weight: 600;
  color: var(--on-surface);
}

.chat-topbar__subtitle {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
}

.chat-topbar__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.chat-topbar__dot--on {
  background: var(--state-success-fg);
}

.chat-topbar__dot--off {
  background: var(--state-warning-fg);
}

.chat-topbar__btn {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-pill);
  color: var(--on-surface-variant);
}

.chat-topbar__btn:hover {
  background: var(--surface-c);
  color: var(--on-surface);
}
</style>
