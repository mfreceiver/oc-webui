/**
 * clientIdentity 单测：X-Client-Id 生命周期（ocdroid 语义的浏览器平移）。
 *
 * 模块内部有模块级缓存 → 每个用例 vi.resetModules() + 动态 import 取新实例。
 * happy-dom 的 globalThis.crypto / localStorage 均为 accessor（getter）属性且
 * localStorage 代理对象的 vi.spyOn 还原不可靠 → 统一用 Object.defineProperty
 * 覆盖为 data property 打桩，afterEach 恢复原 descriptor。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_VERSION } from '../version'
import { CLIENT_NAME } from './client'

const STORAGE_KEY = 'oc-webui:client-id'
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type ClientIdentityModule = typeof import('./clientIdentity')

async function loadIdentity(): Promise<ClientIdentityModule> {
  vi.resetModules()
  return await import('./clientIdentity')
}

/** 原生 accessor descriptors（任何打桩前捕获）。 */
const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
const localStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const realCrypto: Crypto | undefined = cryptoDescriptor?.get?.call(globalThis)

function stubCrypto(value: unknown): void {
  Object.defineProperty(globalThis, 'crypto', { value, configurable: true })
}

/** 用内存 Map 实现的 localStorage 替身覆盖（可注入抛异常行为）。 */
function stubLocalStorage(overrides: {
  getItem?: () => string | null
  setItem?: (key: string, value: string) => void
} = {}): { store: Map<string, string> } {
  const store = new Map<string, string>()
  const base = {
    getItem: (key: string): string | null => store.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      store.set(key, value)
    },
    removeItem: (key: string): void => {
      store.delete(key)
    },
    clear: (): void => {
      store.clear()
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: { ...base, ...overrides },
    configurable: true,
  })
  return { store }
}

function restoreGlobals(): void {
  if (cryptoDescriptor !== undefined) {
    Object.defineProperty(globalThis, 'crypto', cryptoDescriptor)
  }
  if (localStorageDescriptor !== undefined) {
    Object.defineProperty(globalThis, 'localStorage', localStorageDescriptor)
  }
}

afterEach(() => {
  restoreGlobals()
  localStorage.removeItem(STORAGE_KEY)
})

describe('clientIdentity: getClientId()', () => {
  it('首调：生成合法 UUIDv4 并持久化 localStorage', async () => {
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    const { getClientId } = await loadIdentity()
    const id = getClientId()
    expect(id).not.toBeNull()
    expect(id).toMatch(UUID_V4_RE)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(id)
  })

  it('二调返回同值（模块缓存）；模块重载后从 localStorage 读回同一 ID', async () => {
    const { getClientId } = await loadIdentity()
    const first = getClientId()
    expect(getClientId()).toBe(first)
    const reloaded = await loadIdentity()
    expect(reloaded.getClientId()).toBe(first)
  })

  it.each([
    ['超长字符串', 'a'.repeat(200)],
    ['非 UUID 文本', 'not-a-uuid'],
    ['v3 UUID（version nibble 非 4）', '00000000-0000-3000-8000-000000000000'],
    ['variant nibble 非法', '00000000-0000-4000-0000-000000000000'],
  ])('存量非法值（%s）→ 自愈重生成并覆盖写回', async (_label, bad) => {
    localStorage.setItem(STORAGE_KEY, bad)
    const { getClientId } = await loadIdentity()
    const id = getClientId()
    expect(id).toMatch(UUID_V4_RE)
    expect(id).not.toBe(bad)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(id)
  })

  it('localStorage.getItem 抛异常 → 仍生成并返回内存 ID，不崩溃', async () => {
    const setItem = vi.fn()
    stubLocalStorage({
      getItem: () => {
        throw new DOMException('Denied', 'SecurityError')
      },
      setItem,
    })
    const { getClientId } = await loadIdentity()
    expect(getClientId()).toMatch(UUID_V4_RE)
    expect(setItem).toHaveBeenCalledWith(STORAGE_KEY, expect.any(String))
  })

  it('localStorage.setItem 抛异常（Safari 私密模式）→ 返回非 null 内存 ID 且本页稳定，不崩溃', async () => {
    stubLocalStorage({
      setItem: () => {
        throw new DOMException('NoModificationAllowed', 'NoModificationAllowedError')
      },
    })
    const { getClientId } = await loadIdentity()
    const id = getClientId()
    expect(id).toMatch(UUID_V4_RE)
    expect(getClientId()).toBe(id)
  })

  it('优先 crypto.randomUUID（在场即用，不走 getRandomValues）', async () => {
    const randomUUID = vi.fn(() => 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
    const getRandomValues = vi.fn()
    stubCrypto({ randomUUID, getRandomValues })
    const { getClientId } = await loadIdentity()
    expect(getClientId()).toBe('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
    expect(randomUUID).toHaveBeenCalledTimes(1)
    expect(getRandomValues).not.toHaveBeenCalled()
  })

  it('无 randomUUID → crypto.getRandomValues 手拼 fallback，产出合法 UUIDv4 并持久化', async () => {
    expect(realCrypto).toBeDefined()
    const getRandomValues = vi.fn(<T extends Uint8Array<ArrayBuffer>>(arr: T): T =>
      realCrypto!.getRandomValues(arr) as T,
    )
    stubCrypto({ getRandomValues })
    const { getClientId } = await loadIdentity()
    const id = getClientId()
    expect(id).toMatch(UUID_V4_RE)
    expect(getRandomValues).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(id)
  })

  it('getRandomValues 确定性字节 → version=4 / variant=8 nibble 被强制（固定串）', async () => {
    const getRandomValues = vi.fn(<T extends Uint8Array>(arr: T): T => {
      for (let i = 0; i < arr.length; i += 1) arr[i] = i
      return arr
    })
    stubCrypto({ getRandomValues })
    const { getClientId } = await loadIdentity()
    // 字节 00..0f，byte6=0x06→0x46（version 4），byte8=0x08→0x88（variant 8）。
    expect(getClientId()).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f')
  })

  it('randomUUID 抛异常 → 降级 getRandomValues（固定字节确定性结果）', async () => {
    const randomUUID = vi.fn(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    const getRandomValues = vi.fn(<T extends Uint8Array>(arr: T): T => {
      for (let i = 0; i < arr.length; i += 1) arr[i] = i
      return arr
    })
    stubCrypto({ randomUUID, getRandomValues })
    const { getClientId } = await loadIdentity()
    expect(getClientId()).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f')
    expect(randomUUID).toHaveBeenCalledTimes(1)
    expect(getRandomValues).toHaveBeenCalledTimes(1)
  })

  it('crypto 双路径均抛异常 → null（不崩溃，不写 localStorage）', async () => {
    const randomUUID = vi.fn(() => {
      throw new Error('boom')
    })
    const getRandomValues = vi.fn(() => {
      throw new Error('boom')
    })
    stubCrypto({ randomUUID, getRandomValues })
    const { getClientId } = await loadIdentity()
    expect(getClientId()).toBeNull()
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('crypto 完全不可用 → null（不崩溃，不写 localStorage）', async () => {
    stubCrypto(undefined)
    const { getClientId } = await loadIdentity()
    expect(getClientId()).toBeNull()
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })
})

describe('clientIdentity: clientIdentityHeaders()', () => {
  it('Name/Version 恒在；Id 在场时为合法 UUID（恰三头）', async () => {
    const { clientIdentityHeaders } = await loadIdentity()
    const h = clientIdentityHeaders()
    expect(h['X-Client-Name']).toBe(CLIENT_NAME)
    expect(h['X-Client-Version']).toBe(APP_VERSION)
    expect(h['X-Client-Id']).toMatch(UUID_V4_RE)
    expect(Object.keys(h)).toHaveLength(3)
  })

  it('缺 crypto → Name/Version 恒在，X-Client-Id 省略（ocdroid 容忍语义）', async () => {
    stubCrypto(undefined)
    const { clientIdentityHeaders } = await loadIdentity()
    const h = clientIdentityHeaders()
    expect(h['X-Client-Name']).toBe(CLIENT_NAME)
    expect(h['X-Client-Version']).toBe(APP_VERSION)
    expect('X-Client-Id' in h).toBe(false)
  })
})
