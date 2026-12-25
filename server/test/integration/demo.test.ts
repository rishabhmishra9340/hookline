import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createApp } from '../../src/app.ts'
import { loadConfig } from '../../src/config.ts'
import { createDemo, DEMO, sweepDemos } from '../../src/demo.ts'
import { Realtime } from '../../src/realtime.ts'
import { addEndpoint, createDatabase, newProject } from './helpers.ts'

let pool: pg.Pool, app: FastifyInstance, realtime: Realtime
const build = (env: NodeJS.ProcessEnv) => createApp({ pool, config: loadConfig(env), realtime, onWork: () => {} })

beforeAll(async () => {
  const database = await createDatabase()
  pool = database.pool
  realtime = new Realtime(database.url, console.error)
  app = build({ DEMO_ENABLED: 'true' })
  await app.ready()
})
beforeEach(async () => { await pool.query('DELETE FROM projects') })
afterAll(async () => {
  await app.close()
  await realtime.stop()
  await pool.end()
})

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
const as = (apiKey: string) => (method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/v1${url}`, payload, headers: { authorization: `Bearer ${apiKey}` } })
async function visitor() {
  const response = await app.inject({ method: 'POST', url: '/v1/demo' })
  expect(response.statusCode).toBe(201)
  return as(response.json().apiKey)
}
const expireAll = () => pool.query(`UPDATE projects SET demo_expires_at = now() WHERE demo_expires_at IS NOT NULL`)

it('gives each visitor a ready, private demo', async () => {
  const [a, b] = [await visitor(), await visitor()]
  expect((await a('GET', '/lab')).json()).toHaveLength(3)
  expect((await a('POST', '/lab/burst', { count: 5 })).statusCode).toBe(202)
  expect((await a('GET', '/events')).json().items).toHaveLength(5)
  expect((await b('GET', '/events')).json().items).toHaveLength(0)

  const [receiver] = (await a('GET', '/lab')).json()
  expect((await a('PUT', `/lab/${receiver.id}`, { mode: 'down' })).statusCode).toBe(200)
  expect((await b('PUT', `/lab/${receiver.id}`, { mode: 'healthy' })).statusCode).toBe(404)
})

it('refuses everything that could reach outside the demo', async () => {
  const demo = await visitor()
  const [endpoint] = (await demo('GET', '/endpoints')).json()
  const attempts: [Method, string, object?][] = [
    ['POST', '/endpoints', { name: 'x', url: 'https://example.com' }],
    ['PATCH', `/endpoints/${endpoint.id}`, { url: 'https://example.com' }],
    ['DELETE', `/endpoints/${endpoint.id}`],
    ['POST', '/events', { type: 'a.b', data: {} }],
  ]
  for (const [method, url, body] of attempts) {
    const response = await demo(method, url, body)
    expect([method, url, response.statusCode, response.json().error.code]).toEqual([method, url, 403, 'demo_restricted'])
  }
  expect((await demo('GET', '/endpoints')).json()).toHaveLength(3)
  expect((await demo('POST', '/deliveries/replay', {})).statusCode).toBe(200)
})

it('does not restrict a normal key', async () => {
  const owner = as((await newProject(pool)).apiKey)
  expect((await owner('POST', '/endpoints', { name: 'x', url: 'https://example.com' })).statusCode).toBe(201)
  expect((await owner('POST', '/events', { type: 'a.b', data: {} })).statusCode).toBe(202)
})

it('holds the event limit when requests arrive together', async () => {
  const demo = await visitor()
  await pool.query('UPDATE projects SET demo_events_left = 25')
  const codes = (await Promise.all(Array.from({ length: 6 }, () => demo('POST', '/lab/burst', { count: 10 })))).map((r) => r.statusCode)
  expect(codes.filter((code) => code === 202)).toHaveLength(2)
  expect(codes.filter((code) => code === 429)).toHaveLength(4)
  expect((await pool.query('SELECT count(*)::int AS n FROM events')).rows[0].n).toBe(20)
})

it('stops working on expiry, and the sweep removes only expired demos', async () => {
  const owner = await newProject(pool)
  await addEndpoint(pool, owner.id)
  const old = await visitor()
  await old('POST', '/lab/burst', { count: 5 })
  await expireAll()
  const current = await visitor()
  expect((await old('GET', '/events')).statusCode).toBe(401)

  const swept = await sweepDemos(pool)
  expect(swept.projectIds).toHaveLength(1)
  expect(swept.endpointIds).toHaveLength(3)
  expect((await pool.query('SELECT count(*)::int AS n FROM deliveries')).rows[0].n).toBe(0)
  expect((await current('GET', '/lab')).json()).toHaveLength(3)
  expect((await as(owner.apiKey)('GET', '/endpoints')).json()).toHaveLength(1)
})

it('limits how fast demos start, even together', async () => {
  const codes = (await Promise.all(Array.from({ length: DEMO.maxNewPerMinute + 3 }, () => app.inject({ method: 'POST', url: '/v1/demo' })))).map((r) => r.statusCode)
  expect(codes.filter((code) => code === 201)).toHaveLength(DEMO.maxNewPerMinute)
  expect(codes.filter((code) => code === 429)).toHaveLength(3)
})

it('ends the oldest demo when full', async () => {
  const age = () => pool.query(`UPDATE projects SET created_at = created_at - interval '2 minutes'`)
  const first = await createDemo(pool)
  for (let i = 1; i < DEMO.maxLive; i++) { await age(); await createDemo(pool) }
  expect((await as(first.apiKey)('GET', '/stats')).statusCode).toBe(200)
  await age()
  const latest = await createDemo(pool)
  expect((await as(first.apiKey)('GET', '/stats')).statusCode).toBe(401)
  expect((await as(latest.apiKey)('GET', '/stats')).statusCode).toBe(200)
  expect((await pool.query('SELECT count(*)::int AS n FROM projects WHERE demo_expires_at > now()')).rows[0].n).toBe(DEMO.maxLive)
})

it('is off unless enabled, and needs the lab', async () => {
  const plain = build({})
  expect((await plain.inject('/v1/demo')).json()).toEqual({ enabled: false })
  expect((await plain.inject({ method: 'POST', url: '/v1/demo' })).statusCode).not.toBe(201)
  await plain.close()
  expect((await app.inject('/v1/demo')).json()).toEqual({ enabled: true })
  expect(() => loadConfig({ DEMO_ENABLED: 'true', LAB_ENABLED: 'false' })).toThrow('DEMO_ENABLED needs LAB_ENABLED')
})
