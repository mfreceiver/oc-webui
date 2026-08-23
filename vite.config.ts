import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import packageJson from './package.json' with { type: 'json' }

// dev 回路（docs/archive/mvp-plan.md §2.6）：本机 vite dev server 反代到 mar-ubuntu 的 tailscale serve
// 生产入口（LE 证书天然受信）。/file 不配 proxy——与生产屏蔽姿态一致（v1.4，D9）。
// R9 注意：SSE 经此代理的流式/头透传行为须在 M1 实证，不能拿生产 R3 结论覆盖。
const TAILNET_ORIGIN = 'https://mar-ubuntu.taild4b3b5.ts.net'

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    __APP_RELEASE_TAG__: JSON.stringify(`v${packageJson.version}`),
  },
  plugins: [vue()],
  server: {
    proxy: {
      '/slimapi': {
        target: TAILNET_ORIGIN,
        changeOrigin: true,
      },
      // F-030c：/session /question /permission 三个 legacy mount 的 dev 代理已随
      // v4-only 收敛删除（v4 全部流量走 /slimapi 单前缀；DEPLOYMENT 文档同批清理）。
    },
  },
})
