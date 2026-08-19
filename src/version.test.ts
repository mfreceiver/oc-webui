import { afterEach, describe, expect, it, vi } from 'vitest'
import packageJson from '../package.json'

/**
 * SF4（版本来源可证）：src/version 两态——Vite 注入值（VITE_APP_VERSION）优先；
 * 未注入/空串 → 回退 package.json version。resetModules + 动态 import 重求值
 * 模块级常量（import.meta.env 在求值时读取 vi.stubEnv 的当前值）。
 */
async function importVersion() {
  vi.resetModules()
  return await import('./version')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('src/version（SF4 版本来源可证）', () => {
  it('VITE_APP_VERSION 注入 → 三个导出均取注入值（构建期覆盖生效）', async () => {
    vi.stubEnv('VITE_APP_VERSION', '9.9.9-rc1')
    const mod = await importVersion()
    expect(mod.APP_VERSION).toBe('9.9.9-rc1')
    expect(mod.APP_RELEASE_TAG).toBe('v9.9.9-rc1')
    expect(mod.APP_DISPLAY_NAME).toBe('OC-WebUI v9.9.9-rc1')
  })

  it('注入值带首尾空白 → trim 后使用', async () => {
    vi.stubEnv('VITE_APP_VERSION', '  8.8.8  ')
    const mod = await importVersion()
    expect(mod.APP_VERSION).toBe('8.8.8')
    expect(mod.APP_DISPLAY_NAME).toBe('OC-WebUI v8.8.8')
  })

  it('未注入 / 空串 / 纯空白 → 回退 package.json version（无硬编码字面量）', async () => {
    for (const empty of ['', '   ']) {
      vi.stubEnv('VITE_APP_VERSION', empty)
      const mod = await importVersion()
      expect(mod.APP_VERSION).toBe(packageJson.version)
      expect(mod.APP_RELEASE_TAG).toBe(`v${packageJson.version}`)
      expect(mod.APP_DISPLAY_NAME).toBe(`OC-WebUI v${packageJson.version}`)
    }
  })

  it('导出恒为派生关系（TAG/DISPLAY_NAME 由 APP_VERSION 派生，不另设来源）', async () => {
    const mod = await importVersion()
    expect(mod.APP_RELEASE_TAG).toBe(`v${mod.APP_VERSION}`)
    expect(mod.APP_DISPLAY_NAME).toBe(`OC-WebUI v${mod.APP_VERSION}`)
  })
})
