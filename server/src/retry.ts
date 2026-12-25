export interface RetryPolicy { baseMs: number; capMs: number }

/**
 * Exponential backoff with "equal jitter": half the delay is fixed, half random.
 * Without jitter, every delivery that failed in the same outage would retry in
 * the same instant and knock the receiver over again.
 */
export function backoffMs(attempt: number, policy: RetryPolicy, random = Math.random): number {
  const ceiling = Math.min(policy.capMs, policy.baseMs * 2 ** (attempt - 1))
  return Math.round(ceiling / 2 + random() * (ceiling / 2))
}

/** Retry-After is either seconds or an HTTP date. Returns null when unusable. */
export function parseRetryAfter(header: string | undefined, now = Date.now()): number | null {
  if (!header) return null
  if (/^\d+$/.test(header.trim())) return Number(header) * 1000
  const date = Date.parse(header)
  return Number.isNaN(date) ? null : Math.max(0, date - now)
}

/** Never sooner than the receiver asked for, but a receiver can't park us past the cap. */
export function nextDelayMs(attempt: number, retryAfterMs: number | null, policy: RetryPolicy, random = Math.random) {
  return Math.min(policy.capMs, Math.max(backoffMs(attempt, policy, random), retryAfterMs ?? 0))
}
