import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// dev 回路（docs/archive/mvp-plan.md §2.6）：本机 vite dev server 反代到 mar-ubuntu 的 tailscale serve
// 生产入口（LE 证书天然受信）。/file 不配 proxy——与生产屏蔽姿态一致（v1.4，D9）。
// R9 注意：SSE 经此代理的流式/头透传行为须在 M1 实证，不能拿生产 R3 结论覆盖。
// VITE_DEV_PROXY_TARGET 可覆盖代理目标（仅开发期生效，不进构建产物）；缺省为硬编码 tailnet 入口。
const TAILNET_ORIGIN = 'https://mar-ubuntu.taild4b3b5.ts.net'
const devProxyTarget = process.env.VITE_DEV_PROXY_TARGET || TAILNET_ORIGIN

export default defineConfig({
  // tailscale 与 LAN 双入口均在根路径消费同一 dist（docs/DEPLOYMENT.md）。
  base: '/',
  build: {
    // 唯一客户端为 Edge 151 / Chromium（v5 前提），直接对齐现代 target；
    // modulePreload polyfill 仅服务旧浏览器注入场景，此处关闭省体积。
    target: 'chrome150',
    modulePreload: {
      polyfill: false,
    },
  },
  plugins: [vue()],
  server: {
    proxy: {
      '/slimapi': {
        target: devProxyTarget,
        changeOrigin: true,
      },
      // F-030c：/session /question /permission 三个 legacy mount 的 dev 代理已随
      // v4-only 收敛删除（v4 全部流量走 /slimapi 单前缀；DEPLOYMENT 文档同批清理）。
    },
  },
})
