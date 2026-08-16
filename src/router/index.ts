import { createRouter, createWebHashHistory } from 'vue-router'
import HomeView from '../views/HomeView.vue'

// hash 模式路由是硬约束：tailscale serve 内建静态 handler 无 SPA fallback，
// 刷新/直达只有 `#/` 形式能命中 index.html（mvp-plan §2.2）。
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/',
      name: 'home',
      component: HomeView,
    },
  ],
})

export default router
