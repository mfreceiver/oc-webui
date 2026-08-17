/**
 * sidDirectoryCache 单测（micro-PR）：确定性映射的记录/查询/淘汰/清空。
 * 核心不变量：仅查不推导——未命中返回 null，调用方走下一级降级。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearSidDirectoryCache,
  lookupSidDirectory,
  recordSidDirectory,
} from './sidDirectoryCache'

beforeEach(() => {
  clearSidDirectoryCache()
})

describe('sidDirectoryCache', () => {
  it('记录后可查询；未命中返回 null（不推导）', () => {
    expect(lookupSidDirectory('ses_1')).toBeNull()
    recordSidDirectory('ses_1', '/w')
    expect(lookupSidDirectory('ses_1')).toBe('/w')
  })

  it('非空校验：空 sid / 空 directory / 非字符串一律不记录', () => {
    recordSidDirectory('', '/w')
    recordSidDirectory('ses_1', '')
    recordSidDirectory('ses_1' as string, undefined as unknown as string)
    expect(lookupSidDirectory('ses_1')).toBeNull()
    expect(lookupSidDirectory('')).toBeNull()
  })

  it('覆盖更新：同 sid 后写覆盖先写', () => {
    recordSidDirectory('ses_1', '/old')
    recordSidDirectory('ses_1', '/new')
    expect(lookupSidDirectory('ses_1')).toBe('/new')
  })

  it('FIFO 淘汰：超上限（500）时最旧条目被淘汰', () => {
    for (let i = 0; i < 501; i++) recordSidDirectory(`ses_${i}`, `/w${i}`)
    expect(lookupSidDirectory('ses_0')).toBeNull() // 最旧淘汰
    expect(lookupSidDirectory('ses_1')).toBe('/w1')
    expect(lookupSidDirectory('ses_500')).toBe('/w500')
  })
})
