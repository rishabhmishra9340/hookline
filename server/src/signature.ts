import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** Implements the Standard Webhooks scheme (standardwebhooks.com). */
const TOLERANCE_SECONDS = 300

export const createSecret = () => `whsec_${randomBytes(24).toString('base64')}`

export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`
}

/** What a receiver runs. The signed timestamp is what stops a captured request being replayed later. */
export function verify(
  secret: string,
  headers: { id?: string; timestamp?: string; signature?: string },
  body: string,
  nowSeconds = Date.now() / 1000,
): boolean {
  const timestamp = Number(headers.timestamp)
  if (!headers.id || !headers.signature || !Number.isInteger(timestamp)) return false
  if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) return false
  const expected = Buffer.from(sign(secret, headers.id, timestamp, body))
  // The header may carry several signatures while a secret is being rotated.
  return headers.signature.split(' ').some((candidate) => {
    const actual = Buffer.from(candidate)
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  })
}
