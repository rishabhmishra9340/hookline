import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { loadConfig } from '../../src/config.ts'
import { Realtime } from '../../src/realtime.ts'
import { verify } from '../../src/signature.ts'
import { Worker } from '../../src/worker.ts'
import { createDatabase, newProject } from './helpers.ts'

let pool: pg.Pool, app: FastifyInstance, worker: Worker, realtime: Realtime
const received: { headers: Record<string, unknown>; body: string }[] = []
let failures = 0 // the receiver fails this many times, then recovers
const receiver = createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => { body += chunk })
  request.on('end', () => {
    received.push({ headers: request.headers, body })
    response.writeHead(failures-- > 0 ? 500 : 200).end('ok')
  })
})
let receiverUrl: string

beforeAll(async () => {
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve))
  const host = `127.0.0.1:${(receiver.address() as AddressInfo).port}`
  receiverUrl = `http://${host}/hook`
  const database = await createDatabase()
  pool = database.pool
  const config = loadConfig({ PRIVATE_TARGET_ALLOWLIST: host, RETRY_BASE_MS: '20', LAB_ENABLED: 'false' })
  realtime = new Realtime(database.url, console.error)
  await realtime.start()
  worker = new Worker(pool, { ...config.worker, pollMs: 20, retry: config.retry, breaker: config.breaker, allowlist: config.privateTargetAllowlist })
  worker.start()
  app = createApp({ pool, config, realtime, onWork: () => worker.nudge() })
  await app.listen({ port: 0, host: '127.0.0.1' })
})
afterAll(async () => {
  await worker.stop()
  await app.close()
  await realtime.stop()
  await pool.end()
  receiver.close()
})

async function client() {
  const { apiKey } = await newProject(pool)
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: object, headers = {}) => {
    const response = await app.inject({ method, url: `/v1${path}`, payload: body, headers: { authorization: `Bearer ${apiKey}`, ...headers } })
    return { status: response.statusCode, body: response.body ? response.json() : null }
  }
  return { apiKey, call }
}

it('delivers a signed event end to end, retrying with the same id', async () => {
  const { call } = await client()
  const endpoint = await call('POST', '/endpoints', { name: 'Shop', url: receiverUrl, eventTypes: ['order.created'] })
  expect(endpoint.status).toBe(201)
  received.length = 0
  failures = 2
  await call('POST', '/events', { type: 'user.deleted', data: {} }) // not subscribed
  const { status, body: event } = await call('POST', '/events', { type: 'order.created', data: { total: 42 } })
  expect(status).toBe(202)

  const detail = await vi.waitFor(async () => {
    const { body } = await call('GET', `/events/${event.id}`)
    expect(body.deliveries[0].status).toBe('succeeded')
    return body
  }, 5_000)
  expect(detail.deliveries[0].attempts.map((a: { statusCode: number }) => a.statusCode)).toEqual([500, 500, 200])
  expect(received).toHaveLength(3)
  for (const { headers, body } of received) {
    expect(headers['webhook-id']).toBe(event.id)
    expect(JSON.parse(body)).toMatchObject({ type: 'order.created', data: { total: 42 } })
    expect(verify(endpoint.body.secret, {
      id: headers['webhook-id'] as string, timestamp: headers['webhook-timestamp'] as string, signature: headers['webhook-signature'] as string,
    }, body)).toBe(true)
  }
  expect((await call('GET', '/stats')).body).toMatchObject({ attempts: 3, ok: 1, pending: 0, dead: 0 })
})

describe('idempotency', () => {
  it('creates one event for concurrent identical requests, and rejects a changed body', async () => {
    const { call } = await client()
    const key = { 'idempotency-key': 'order-1' }
    const responses = await Promise.all(Array.from({ length: 10 }, () => call('POST', '/events', { type: 'a.b', data: { n: 1 } }, key)))
    expect(new Set(responses.map((r) => r.body.id)).size).toBe(1)
    expect(responses.filter((r) => r.status === 202)).toHaveLength(1)
    expect((await call('POST', '/events', { type: 'a.b', data: { n: 2 } }, key)).status).toBe(409)
  })
})

describe('security', () => {
  it('requires a valid key', async () => {
    expect((await app.inject('/v1/stats')).statusCode).toBe(401)
    expect((await app.inject({ url: '/v1/stats', headers: { authorization: 'Bearer nope' } })).statusCode).toBe(401)
  })
  it('keeps projects apart', async () => {
    const [a, b] = [await client(), await client()]
    const endpoint = (await a.call('POST', '/endpoints', { name: 'x', url: 'https://example.com', eventTypes: ['never.sent'] })).body
    const event = (await a.call('POST', '/events', { type: 'a.b', data: {} })).body
    expect((await b.call('GET', `/events/${event.id}`)).status).toBe(404)
    expect((await b.call('PATCH', `/endpoints/${endpoint.id}`, { name: 'y' })).status).toBe(404)
    expect((await b.call('DELETE', `/endpoints/${endpoint.id}`)).status).toBe(404)
    expect((await b.call('GET', '/endpoints')).body).toEqual([])
    expect((await b.call('GET', '/events')).body.items).toEqual([])
  })
  it('refuses internal URLs and never lists secrets', async () => {
    const { call } = await client()
    const blocked = await call('POST', '/endpoints', { name: 'x', url: 'http://169.254.169.254/latest' })
    expect(blocked).toMatchObject({ status: 400, body: { error: { code: 'blocked_url' } } })
    await call('POST', '/endpoints', { name: 'x', url: 'https://example.com' })
    expect(JSON.stringify((await call('GET', '/endpoints')).body)).not.toContain('whsec_')
  })
})

it('pages through events without gaps or repeats', async () => {
  const { call } = await client()
  const ids: string[] = []
  for (let n = 0; n < 7; n++) ids.unshift((await call('POST', '/events', { type: 'a.b', data: { n } })).body.id)
  const seen: string[] = []
  let cursor: string | null = ''
  while (cursor !== null) {
    const { body }: { body: any } = await call('GET', `/events?limit=3${cursor && `&cursor=${cursor}`}`)
    seen.push(...body.items.map((e: { id: string }) => e.id))
    cursor = body.nextCursor
  }
  expect(seen).toEqual(ids)
  expect((await call('GET', '/events?cursor=garbage')).status).toBe(400)
})

it('streams a change signal to the dashboard', async () => {
  const { apiKey, call } = await client()
  const { port } = app.server.address() as AddressInfo
  const response = await fetch(`http://127.0.0.1:${port}/v1/stream`, { headers: { authorization: `Bearer ${apiKey}` } })
  const reader = response.body!.getReader()
  await reader.read() // greeting
  await call('POST', '/events', { type: 'a.b', data: {} })
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('data: changed')
  await reader.cancel()
})
