import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { send } from '../../src/http-sender.ts'
import { assertTargetUrl, isPublicAddress } from '../../src/ssrf.ts'

const none = new Set<string>()
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((fn) => fn()))

async function receiver(handler: RequestListener) {
  const server = createServer(handler).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  cleanup.push(() => { server.closeAllConnections(); server.close() })
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url: `http://${host}/`, options: { timeoutMs: 300, allowlist: new Set([host]) } }
}

describe('SSRF guard', () => {
  it.each(['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.1', '172.31.0.1', '100.64.0.1', '0.0.0.0',
    '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::'])('blocks %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false)
  })
  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('allows %s', (ip) => expect(isPublicAddress(ip)).toBe(true))

  it.each(['http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://[::ffff:7f00:1]/',
    'http://localhost/', 'http://user:pw@example.com/', 'file:///etc/passwd'])('refuses to save %s', (url) => {
    expect(() => assertTargetUrl(new URL(url), none)).toThrow()
  })

  it('checks the address a name resolves to when connecting', async () => {
    // Trailing dot: passes the name check, so only the connect-time guard can stop it.
    const result = await send('http://localhost.:9/', {}, '{}', { timeoutMs: 2_000, allowlist: none })
    expect(result).toMatchObject({ ok: false, statusCode: null, error: expect.stringContaining('private network') })
  })
})

describe('send', () => {
  it('reports the status, body and Retry-After', async () => {
    const { url, options } = await receiver((_q, r) => r.writeHead(429, { 'retry-after': '7' }).end('busy'))
    expect(await send(url, {}, '{}', options)).toMatchObject({ ok: false, statusCode: 429, responseBody: 'busy', retryAfterMs: 7_000 })
  })
  it('does not follow redirects', async () => {
    let hits = 0
    const { url, options } = await receiver((_q, r) => { hits++; r.writeHead(302, { location: '/elsewhere' }).end() })
    expect(await send(url, {}, '{}', options)).toMatchObject({ ok: false, statusCode: 302 })
    expect(hits).toBe(1)
  })
  it('enforces a total deadline on a receiver that drips bytes', async () => {
    const { url, options } = await receiver((_q, r) => {
      r.writeHead(200)
      const drip = setInterval(() => r.write('.'), 50)
      r.on('close', () => clearInterval(drip))
    })
    const result = await send(url, {}, '{}', options)
    expect(result).toMatchObject({ ok: false, error: 'Timed out after 300ms' })
    expect(result.durationMs).toBeLessThan(1_000)
  })
  it('stops reading a huge response', async () => {
    const { url, options } = await receiver((_q, r) => r.end('x'.repeat(5_000_000)))
    const result = await send(url, {}, '{}', options)
    expect(result.ok).toBe(true)
    expect(result.responseBody).toHaveLength(2_048)
  })
})
