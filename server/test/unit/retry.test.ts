import { describe, expect, it } from 'vitest'
import { backoffMs, nextDelayMs, parseRetryAfter } from '../../src/retry.ts'

const policy = { baseMs: 1_000, capMs: 60_000 }

describe('backoff', () => {
  it('doubles per attempt, with the random part between half and full', () => {
    expect([1, 2, 3].map((n) => backoffMs(n, policy, () => 0))).toEqual([500, 1_000, 2_000])
    expect([1, 2, 3].map((n) => backoffMs(n, policy, () => 1))).toEqual([1_000, 2_000, 4_000])
  })
  it('is capped, even for absurd attempt numbers', () => {
    expect(backoffMs(5_000, policy, () => 1)).toBe(60_000)
  })
})

describe('Retry-After', () => {
  it('reads seconds and HTTP dates', () => {
    const now = Date.parse('2026-01-01T00:00:00Z')
    expect(parseRetryAfter('30')).toBe(30_000)
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', now)).toBe(10_000)
    expect(parseRetryAfter('Wed, 31 Dec 2025 00:00:00 GMT', now)).toBe(0)
    expect(parseRetryAfter('soon')).toBeNull()
  })
  it('delays a retry but cannot exceed the cap', () => {
    expect(nextDelayMs(1, 20_000, policy, () => 0)).toBe(20_000)
    expect(nextDelayMs(1, 999_999_999, policy, () => 0)).toBe(60_000)
    expect(nextDelayMs(3, 1, policy, () => 0)).toBe(2_000)
  })
})
