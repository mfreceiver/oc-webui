import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import StartupGateView from '../views/StartupGateView.vue'
import WorkspaceView from '../views/WorkspaceView.vue'
import EmptySessionView from '../views/EmptySessionView.vue'
import ChatSessionView from '../features/chat/ChatSessionView.vue'

// hash 模式路由是硬约束：tailscale serve 内建静态 handler 无 SPA fallback，
// 刷新/直达只有 `#/` 形式能命中 index.html（docs/archive/mvp-plan.md §2.2）。
// v5：启动门禁通过后进入 WorkspaceView，由 WorkspaceLayout 承载三栏。
export const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: StartupGateView,
    children: [{
      path: '',
      component: WorkspaceView,
      children: [
        { path: '', name: 'workspace-empty', component: EmptySessionView },
        { path: '/s/:sessionId', name: 'session-chat', component: ChatSessionView },
        { path: '/s/:sessionId/context', name: 'session-context', component: ChatSessionView, meta: { rightTab: 'context' } },
        { path: '/s/:sessionId/files', name: 'session-files', component: ChatSessionView, meta: { rightTab: 'files' } },
        { path: '/s/:sessionId/diff', name: 'session-diff', component: ChatSessionView, meta: { rightTab: 'diff' } },
      ],
    }],
  },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

export default router
