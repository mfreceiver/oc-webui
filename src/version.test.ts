import { describe, expect, it } from 'vitest'
import packageJson from '../package.json'
import { APP_DISPLAY_NAME, APP_RELEASE_TAG, APP_VERSION } from './version'

/**
 * SF4（版本来源可证）：v5 起 src/version 为单一来源——APP_VERSION 直接取
 * package.json 的 version 字段（VITE_APP_VERSION 环境注入分支已删除）；
 * TAG / DISPLAY_NAME 均由 APP_VERSION 派生，不另设来源。
 */
describe('src/version（SF4 版本单一来源）', () => {
  it('APP_VERSION 直接取 package.json version（无环境分支、无硬编码字面量）', () => {
    expect(APP_VERSION).toBe(packageJson.version)
  })

  it('导出恒为派生关系（TAG/DISPLAY_NAME 由 APP_VERSION 派生）', () => {
    expect(APP_RELEASE_TAG).toBe(`v${APP_VERSION}`)
    expect(APP_DISPLAY_NAME).toBe(`OC-WebUI v${APP_VERSION}`)
  })
})
