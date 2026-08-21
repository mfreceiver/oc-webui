<script setup lang="ts">
// RightPane（Wave 2 §3.1 右栏容器）：顶部 tab 条 [上下文][文件][Diff]
//（14px，选中下划线 2px primary）+ 内容区 overflow-y auto。tab 状态由
// useRightPane 模块级单例管理（openFile 联动会切到 files tab——见
// useRightPane.ts）。two/one 档抽屉骨架在 MainShell，本组件只负责内容。
//
// 数据源全部经 props 下传（MainShell 统一装配）；FilesTab 自行加载目录/文件。
import type { MessageSkeleton, ProviderEntry, SessionSkeleton } from '../../api/protocol'
import type { MessageRow, MessageTokenUsage } from '../chat/ChatMessageList.vue'
import type { TodoSnapshot } from '../../chat/todoState'
import { computed } from 'vue'
import { directoryColor } from '../../composables/useDirectoryColor'
import { useRightPane, type RightPaneTab } from '../../composables/useRightPane'
import FilesTab from './FilesTab.vue'
import DiffTab from './DiffTab.vue'
import ContextTab from './ContextTab.vue'
import type { ContextUsage } from './UsageRing.vue'

const emit = defineEmits<{
  /** T2（#12）：与 ContextTab 同签名透传（message + variant）。 */
  toast: [message: string, variant?: 'info' | 'success' | 'warning' | 'error']
}>()

const props = defineProps<{
  /** 当前会话 id（null = 未选会话 → 文件/Diff tab 空态引导）。 */
  sessionId: string | null
  /** 当前会话资源目录（§6.1 红线：右栏一切请求绑定它）。 */
  directory: string | null
  /** 会话骨架（DiffTab 统计条 / ContextTab 会话信息数据源）。 */
  session: SessionSkeleton | null
  /** 会话列表页级降级（v4 global envelope degraded 透出；转发 ContextTab，T3 消费）。 */
  sessionPageDegraded?: boolean
  /** DiffTab 仍消费原始消息；ContextTab 只消费显式窄类型投影。 */
  messages: MessageSkeleton[]
  contextMessages: MessageRow[]
  providers: ProviderEntry[]
  contextUsage: ContextUsage | null
  /** 最近一次请求的 token 分解（ChatView lastRequestTokens expose；⑥⑦：agent 为
   *  最近一次消息的 agent 标注——车道 A 扩展 ChatView expose，缺省不渲染）。 */
  lastRequestTokens?: {
    tokens: MessageTokenUsage
    model: string | null
    providerID: string | null
    agent?: string | null
  } | null
  /** 待办快照（由 MainShell 从 contextMessages 提取并传入；转发 ContextTab）。 */
  todos?: TodoSnapshot | null
}>()

const { tab, setTab } = useRightPane()
const directoryColorValue = computed(() =>
  props.directory === null || props.directory.trim() === '' ? null : directoryColor(props.directory),
)

const TABS: { key: RightPaneTab; label: string }[] = [
  { key: 'context', label: '会话信息' },
  { key: 'files', label: '文件' },
  { key: 'diff', label: 'Diff' },
]

/** 文件/Diff tab 需要会话上下文；未选会话时显示引导而非崩溃。 */
const hasSession = () => props.sessionId !== null && props.directory !== null
</script>

<template>
  <aside
    class="right-pane"
    data-testid="right-pane"
    aria-label="会话信息"
    :style="directoryColorValue === null ? undefined : { '--right-pane-directory-color': directoryColorValue }"
  >
    <nav class="right-pane__tabs" role="tablist" aria-label="右栏面板">
      <button
        v-for="t in TABS"
        :key="t.key"
        type="button"
        role="tab"
        class="right-pane__tab"
        :class="{ 'right-pane__tab--active': tab === t.key }"
        :aria-selected="tab === t.key"
        :data-testid="`rightpane-tab-${t.key}`"
        @click="setTab(t.key)"
      >
        {{ t.label }}
      </button>
    </nav>

    <div class="right-pane__body" data-testid="rightpane-body">
      <ContextTab
        v-if="tab === 'context'"
        :session="session"
        :context-usage="contextUsage"
        :last-request-tokens="lastRequestTokens"
        :session-page-degraded="sessionPageDegraded"
        :todos="todos"
        @toast="(message, variant) => emit('toast', message, variant)"
      />

      <template v-else-if="tab === 'files'">
        <p v-if="!hasSession()" class="right-pane__hint" data-testid="rightpane-no-session">
          选择一个会话后查看其引用的文件
        </p>
        <FilesTab v-else :directory="directory!" />
      </template>

      <template v-else-if="tab === 'diff'">
        <p v-if="!hasSession()" class="right-pane__hint" data-testid="rightpane-no-session">
          选择一个会话后查看其 diff
        </p>
        <DiffTab
          v-else
          :key="sessionId!"
          :session-id="sessionId!"
          :directory="directory!"
          :session="session"
          :messages="messages"
        />
      </template>

    </div>
  </aside>
</template>

<style scoped>
.right-pane {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--surface-c-low);
  /* 外层 shell 负责左右边界，避免与之叠成双线。 */
}

/* §5.3 Tab 条：surface 底 1px outline-variant；三 tab 均分整条宽度。 */
.right-pane__tabs {
  flex-shrink: 0;
  display: flex;
  align-items: stretch;
  gap: 0;
  padding: 0 var(--sp-2);
  border-bottom: 1px solid var(--outline-variant);
  background: var(--surface);
}

.right-pane__tab {
  position: relative;
  flex: 1;
  min-width: 0;
  padding: var(--sp-3) var(--sp-2) calc(var(--sp-3) - var(--sp-0));
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--on-surface-variant);
  font-size: var(--fs-body);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.right-pane__tab:hover {
  color: var(--on-surface);
}
.right-pane__tab--active {
  color: var(--on-surface);
  border-bottom-color: var(--right-pane-directory-color, var(--primary));
}

.right-pane__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.right-pane__hint {
  margin: var(--sp-4) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  line-height: var(--lh-prose);
}
</style>
