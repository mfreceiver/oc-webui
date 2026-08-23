import packageJson from '../package.json'

/**
 * 版本单一来源（SF4：版本来源可证）：直接取 `package.json` 的 `version` 字段
 * （package.json:4，随 `pnpm version` bump 自动跟随，不在此硬编码字面量）。
 * v5 起删除 VITE_APP_VERSION 注入分支——package.json 即唯一事实源（resolveJsonModule
 * 由 @vue/tsconfig 提供，经 tsconfig.base.json 继承，无需额外开启）。
 * 消费方（src/api/client.ts CLIENT_VERSION、src/components/panes/LeftPane.vue 与
 * src/views/MainShell.vue 的字标）一律 import 本模块，无重复定义。
 */
export const APP_VERSION = packageJson.version
export const APP_RELEASE_TAG = `v${APP_VERSION}`
export const APP_DISPLAY_NAME = `OC-WebUI v${APP_VERSION}`
