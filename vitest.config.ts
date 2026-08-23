import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// 组件挂载测试需要 DOM 环境；纯函数测试（parse/client）不受影响。
// exclude 显式重声明：vitest 默认 exclude 不含 .slim/**，会把并行 worktree
// lane（.slim/worktrees/）下的源码副本一并扫入（3 份代码库互相污染计数）。
export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'happy-dom',
    setupFiles: ['./src/test/setup.dom.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/cypress/**', '**/.{idea,git,cache,output,temp}/**', '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*', '**/.slim/**'],
  },
})
