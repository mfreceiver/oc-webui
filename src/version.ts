import packageJson from '../package.json'

/**
 * 版本单一来源（SF4：版本来源可证）：
 * - 首选 Vite 注入 `import.meta.env.VITE_APP_VERSION`（VITE_ 前缀环境变量才会
 *   进客户端包；构建/CI 可用它注入 git tag 等发布版本，覆盖 package 版本）；
 * - 未注入或为空 → 回退 `package.json` 的 `version` 字段（回退默认值来源：
 *   package.json:4，随 `pnpm version` bump 自动跟随，不在此硬编码 3.1.3 字面量）。
 * 消费方（src/api/client.ts CLIENT_VERSION、src/components/panes/LeftPane.vue 与
 * src/views/MainShell.vue 的字标）一律 import 本模块，无重复定义。
 */
const injected = import.meta.env.VITE_APP_VERSION
export const APP_VERSION =
  typeof injected === 'string' && injected.trim() !== '' ? injected.trim() : packageJson.version
export const APP_RELEASE_TAG = `v${APP_VERSION}`
export const APP_DISPLAY_NAME = `OC-WebUI v${APP_VERSION}`
