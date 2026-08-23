import { createRouter, createWebHashHistory } from 'vue-router'
import MainShell from '../views/MainShell.vue'

// hash 模式路由是硬约束：tailscale serve 内建静态 handler 无 SPA fallback，
// 刷新/直达只有 `#/` 形式能命中 index.html（docs/archive/mvp-plan.md §2.2）。
// P0（redesign §6.P0）：/ 切到 MainShell 三栏外壳；P4：旧 HomeView 已删除。
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/',
      name: 'home',
      component: MainShell,
    },
  ],
})

export default router
