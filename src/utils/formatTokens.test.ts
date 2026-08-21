import { describe, expect, it } from 'vitest'
import { formatTokens } from './formatTokens'

describe('formatTokens', () => {
  it('keeps sub-thousand values whole', () => {
    expect(formatTokens(0)).toBe('0')
    expect(formatTokens(999)).toBe('999')
    expect(formatTokens(-999)).toBe('-999')
  })

  it('uses one decimal k notation for thousands', () => {
    expect(formatTokens(1_000)).toBe('1.0k')
    expect(formatTokens(44_236)).toBe('44.2k')
  })

  it('uses M notation for millions and avoids a rounded 1000k', () => {
    expect(formatTokens(999_950)).toBe('1.0M')
    expect(formatTokens(999_999)).toBe('1.0M')
    expect(formatTokens(1_000_000)).toBe('1.0M')
    expect(formatTokens(3_564_451)).toBe('3.6M')
  })

  it('uses a placeholder for non-finite and runtime-invalid input', () => {
    expect(formatTokens(Number.NaN)).toBe('-')
    expect(formatTokens(Infinity)).toBe('-')
    expect(formatTokens(undefined as unknown as number)).toBe('-')
  })

  it('uses scientific notation for finite values above the compact-unit range', () => {
    expect(formatTokens(Number.MAX_VALUE)).toBe('1.8e+308')
  })
})
