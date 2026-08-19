<script setup lang="ts">
// RightPane（redesign §4 右栏容器）：顶部 tab 条 [文件][Diff][上下文]
//（14px，选中下划线 2px primary）+ 内容区 overflow-y auto。tab 状态由
// useRightPane 模块级单例管理（openFile 联动会切到 files tab——见
// useRightPane.ts）。two/one 档抽屉骨架在 MainShell，本组件只负责内容。
//
// 数据源全部经 props 下传（MainShell 统一装配）：本组件不直接发请求，
// 网络动作只发生在 FilesTab（getFileContent）与 DiffTab（getExpand）。
import type {
  ApiMode,
  DirectoryEntry,
  MessageSkeleton,
  SessionSkeleton,
  SessionStatusEntry,
} from '../../api/protocol'
import type { SseState } from '../../sse/connect'
import { useRightPane, type RightPaneTab, type TokenStreamDiagnostics } from '../../composables/useRightPane'
import FilesTab from './FilesTab.vue'
import DiffTab from './DiffTab.vue'
import ContextTab from './ContextTab.vue'

const props = defineProps<{
  /** 当前会话 id（null = 未选会话 → 文件/Diff tab 空态引导）。 */
  sessionId: string | null
  /** 当前会话资源目录（§6.1 红线：右栏一切请求绑定它）。 */
  directory: string | null
  mode: ApiMode
  wireVersion: number
  /** 会话骨架（DiffTab 统计条 / ContextTab 会话卡数据源）。 */
  session: SessionSkeleton | null
  sessionStatus: SessionStatusEntry | null
  /** 当前会话消息数与骨架（ChatView 诊断暴露）。 */
  messageCount: number
  messages: MessageSkeleton[]
  /** 控制面 SSE 状态（ContextTab 连接状态卡）。 */
  sse: SseState
  tokenDiagnostics: TokenStreamDiagnostics | null
  /** Linked 项目与目录权威数据（ContextTab linked 表）。 */
  favorites: string[]
  directories: DirectoryEntry[] | null
  statuses: Record<string, SessionStatusEntry>
}>()

const { tab, setTab } = useRightPane()

const TABS: { key: RightPaneTab; label: string }[] = [
  { key: 'files', label: '文件' },
  { key: 'diff', label: 'Diff' },
  { key: 'context', label: '上下文' },
]

/** 文件/Diff tab 需要会话上下文；未选会话时显示引导而非崩溃。 */
const hasSession = () => props.sessionId !== null && props.directory !== null
</script>

<template>
  <aside class="right-pane" data-testid="right-pane" aria-label="会话信息">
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
      <template v-if="tab === 'files'">
        <p v-if="!hasSession()" class="right-pane__hint" data-testid="rightpane-no-session">
          选择一个会话后查看其引用的文件
        </p>
        <FilesTab v-else :directory="directory!" :messages="messages" />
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
          :mode="mode"
          :wire-version="wireVersion"
          :session="session"
          :messages="messages"
        />
      </template>

      <ContextTab
        v-else
        :session="session"
        :session-status="sessionStatus"
        :message-count="messageCount"
        :sse="sse"
        :token-diagnostics="tokenDiagnostics"
        :mode="mode"
        :wire-version="wireVersion"
        :favorites="favorites"
        :directories="directories"
        :statuses="statuses"
      />
    </div>
  </aside>
</template>

<style scoped>
.right-pane {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--surface);
  border-left: 1px solid var(--outline-variant);
}

/* §5.3 Tab 条：surface 底 1px outline-variant；选中下划线 2px primary。 */
.right-pane__tabs {
  flex-shrink: 0;
  display: flex;
  align-items: stretch;
  gap: var(--sp-1);
  padding: 0 var(--sp-3);
  border-bottom: 1px solid var(--outline-variant);
  background: var(--surface);
}

.right-pane__tab {
  position: relative;
  padding: var(--sp-3) var(--sp-2) calc(var(--sp-3) - 2px);
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--on-surface-variant);
  font-size: 14px;
  cursor: pointer;
}
.right-pane__tab:hover {
  color: var(--on-surface);
}
.right-pane__tab--active {
  color: var(--on-surface);
  border-bottom-color: var(--primary);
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
  line-height: 1.6;
}
</style>
