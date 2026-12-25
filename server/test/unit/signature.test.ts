import { expect, it } from 'vitest'
import { createSecret, sign, verify } from '../../src/signature.ts'

const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
const at = 1_614_265_330
const body = '{"test": 2432232314}'
const id = 'msg_p5jXN8AQM9LWM0D4loKWxJek'

it('matches the published Standard Webhooks example', () => {
  expect(sign(secret, id, at, body)).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=')
})

it('rejects anything altered, stale or missing', () => {
  const headers = { id, timestamp: String(at), signature: sign(secret, id, at, body) }
  expect(verify(secret, headers, body, at)).toBe(true)
  expect(verify(secret, headers, body + ' ', at)).toBe(false)
  expect(verify(secret, { ...headers, id: 'other' }, body, at)).toBe(false)
  expect(verify(createSecret(), headers, body, at)).toBe(false)
  expect(verify(secret, headers, body, at + 301)).toBe(false)
  expect(verify(secret, { ...headers, signature: undefined }, body, at)).toBe(false)
})

it('accepts any one of several signatures, for secret rotation', () => {
  const signature = `v1,old ${sign(secret, id, at, body)}`
  expect(verify(secret, { id, timestamp: String(at), signature }, body, at)).toBe(true)
})
