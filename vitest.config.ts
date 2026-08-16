import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// 组件挂载测试需要 DOM 环境；纯函数测试（parse/client）不受影响。
export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'happy-dom',
  },
})
