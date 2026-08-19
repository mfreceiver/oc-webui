import { describe, expect, it } from 'vitest'
import { ref, type ComputedRef } from 'vue'
import { DIRECTORY_PALETTE, directoryColor, djb2, useDirectoryColor } from './useDirectoryColor'

describe('djb2', () => {
  it('空串返回种子值 5381', () => {
    expect(djb2('')).toBe(5381)
  })

  it('已知输入稳定（5381*33+97）', () => {
    expect(djb2('a')).toBe(177670)
  })

  it('同一输入多次调用结果一致（确定性）', () => {
    const p = '/home/mar/personal_projects/oc-webui'
    expect(djb2(p)).toBe(djb2(p))
  })

  it('返回无符号 32 位整数', () => {
    const h = djb2('/some/fairly/long/directory/path/✓')
    expect(h).toBeGreaterThanOrEqual(0)
    expect(h).toBeLessThanOrEqual(0xffffffff)
    expect(Number.isInteger(h)).toBe(true)
  })
})

describe('directoryColor', () => {
  it('同一路径恒同色', () => {
    const p = '/home/mar/projects/foo'
    expect(directoryColor(p)).toBe(directoryColor(p))
  })

  it('结果恒在 16 色调色板内', () => {
    const samples = [
      '',
      '/',
      '/home',
      '/home/mar',
      '/home/mar/personal_projects/oc-webui',
      '/tmp/x',
      'relative/path',
      '/a/b/c/d/e/f/g',
      '/路径/含中文',
      '/path with spaces',
      '/very/' + 'deep/'.repeat(40) + 'path',
      '/Users/mar/work/api',
      '/Users/mar/work/web',
      '/Users/mar/work/infra',
      '/opt/λ',
      '/0',
    ]
    for (const s of samples) {
      expect(DIRECTORY_PALETTE).toContain(directoryColor(s))
    }
  })

  it('索引由 djb2 % 16 决定', () => {
    const p = '/home/mar/projects/foo'
    expect(directoryColor(p)).toBe(DIRECTORY_PALETTE[djb2(p) % 16])
  })
})

describe('useDirectoryColor', () => {
  it('裸值与 ref 输入均返回 ComputedRef 色值', () => {
    const p = '/home/mar/projects/foo'
    expect(useDirectoryColor(p).value).toBe(directoryColor(p))
    const dirRef = ref(p)
    const color = useDirectoryColor(dirRef)
    expect(color.value).toBe(directoryColor(p))
    dirRef.value = '/other/dir'
    expect(color.value).toBe(directoryColor('/other/dir'))
    // 类型断言：确为 ComputedRef 形态
    const asComputed: ComputedRef<string> = color
    expect(asComputed.value).toBe(directoryColor('/other/dir'))
  })
})
