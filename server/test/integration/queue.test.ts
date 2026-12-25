import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { replay } from '../../src/deliveries.ts'
import { ingest } from '../../src/events.ts'
import { transaction } from '../../src/db.ts'
import { claim, complete, type Job } from '../../src/queue.ts'
import { addEndpoint, createDatabase, newProject, result } from './helpers.ts'

let pool: pg.Pool
let projectId: string
const LEASE = 30_000
const policy = { retry: { baseMs: 60_000, capMs: 60_000 }, breaker: { threshold: 3, cooldownMs: 60_000 } }

beforeAll(async () => { pool = (await createDatabase()).pool })
afterAll(() => pool.end())
beforeEach(async () => {
  await pool.query('TRUNCATE projects CASCADE')
  projectId = (await newProject(pool)).id
})

const emit = async (count: number, maxAttempts = 5) => {
  for (let n = 0; n < count; n++) await ingest(pool, projectId, { type: 'order.created', data: { n } }, maxAttempts)
}
const endpoint = async (id: string) => (await pool.query('SELECT * FROM endpoints WHERE id = $1', [id])).rows[0]
const delivery = async (id: string) => (await pool.query('SELECT * FROM deliveries WHERE id = $1', [id])).rows[0]
const claimOne = async (): Promise<Job> => {
  const [job] = await claim(pool, 1, LEASE)
  if (!job) throw new Error('expected a job')
  return job
}
const makeDue = () => pool.query("UPDATE deliveries SET next_attempt_at = now() WHERE status = 'pending'")

describe('claiming with competing workers', () => {
  it('hands out every delivery exactly once', async () => {
    for (let n = 0; n < 4; n++) await addEndpoint(pool, projectId, { maxInFlight: 100 })
    await emit(25)
    const seen: string[] = []
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let idle = 0; idle < 5;) {
        const jobs = await claim(pool, 7, LEASE)
        seen.push(...jobs.map((j) => j.id))
        idle = jobs.length ? 0 : idle + 1
      }
    }))
    expect(seen).toHaveLength(100)
    expect(new Set(seen).size).toBe(100)
  })

  it('never exceeds an endpoint\'s max_in_flight', async () => {
    const id = await addEndpoint(pool, projectId, { maxInFlight: 3 })
    await emit(20)
    for (let round = 0; round < 10; round++) {
      await Promise.all(Array.from({ length: 10 }, () => claim(pool, 2, LEASE)))
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM deliveries WHERE endpoint_id = $1 AND status = 'in_flight'", [id])
      // Fewer is fine: a worker that finds the endpoint locked moves on instead of waiting.
      expect(rows[0].n).toBeGreaterThan(0)
      expect(rows[0].n).toBeLessThanOrEqual(3)
      await pool.query("UPDATE deliveries SET status = 'pending' WHERE status = 'in_flight'")
    }
  })

  it('leaves an endpoint alone while another worker is deciding, without waiting for it', async () => {
    const contested = await addEndpoint(pool, projectId)
    const free = await addEndpoint(pool, projectId)
    await emit(1)
    await transaction(pool, async (other) => {
      await other.query('SELECT 1 FROM endpoints WHERE id = $1 FOR UPDATE', [contested])
      expect((await claim(pool, 10, LEASE)).map((j) => j.endpointId)).toEqual([free])
    })
    expect((await claim(pool, 10, LEASE)).map((j) => j.endpointId)).toEqual([contested])
  })

  it('shares capacity fairly when one endpoint has a huge backlog', async () => {
    const busy = await addEndpoint(pool, projectId, { maxInFlight: 100 })
    await emit(50)
    const quiet = await addEndpoint(pool, projectId, { maxInFlight: 100 })
    await emit(5)
    const jobs = await claim(pool, 10, LEASE)
    expect(jobs.filter((j) => j.endpointId === quiet)).toHaveLength(5)
    expect(jobs.filter((j) => j.endpointId === busy)).toHaveLength(5)
  })
})

describe('crash recovery', () => {
  it('re-claims after the lease expires and ignores the first worker\'s late result', async () => {
    await addEndpoint(pool, projectId)
    await emit(1)
    const crashed = await claimOne()
    expect(await claim(pool, 1, LEASE)).toEqual([])
    await pool.query("UPDATE deliveries SET locked_until = now() - interval '1 second'")
    const second = await claimOne()
    expect(second).toMatchObject({ id: crashed.id, attemptNumber: 2 })

    expect(await complete(pool, crashed, result(500), policy)).toBe('stale')
    expect((await delivery(second.id)).status).toBe('in_flight')
    expect(await complete(pool, second, result(200), policy)).toBe('succeeded')
    expect((await pool.query('SELECT * FROM attempts')).rowCount).toBe(1)
  })
})

describe('retries and dead letters', () => {
  it('schedules a retry, gives up when attempts run out, and can be replayed', async () => {
    await addEndpoint(pool, projectId)
    await emit(1, 2)
    const first = await claimOne()
    expect(await complete(pool, first, result(500), policy)).toBe('retrying')
    expect(await claim(pool, 1, LEASE)).toEqual([]) // waiting out the backoff
    await makeDue()
    expect(await complete(pool, await claimOne(), result(500), policy)).toBe('dead')
    await makeDue()
    expect(await claim(pool, 1, LEASE)).toEqual([])

    expect(await replay(pool, projectId, {}, 2)).toBe(1)
    const replayed = await claimOne()
    expect(replayed.attemptNumber).toBe(3)
    expect(await complete(pool, replayed, result(200), policy)).toBe('succeeded')
    expect(await replay(pool, projectId, { deliveryId: replayed.id }, 2)).toBe(0) // only dead ones
  })

  it('disables an endpoint that answers 410 Gone', async () => {
    const id = await addEndpoint(pool, projectId)
    await emit(2)
    expect(await complete(pool, await claimOne(), result(410), policy)).toBe('dead')
    expect((await endpoint(id)).enabled).toBe(false)
    expect(await claim(pool, 10, LEASE)).toEqual([])
  })
})

describe('circuit breaker', () => {
  it('opens after repeated failures, probes once, and closes on success', async () => {
    const id = await addEndpoint(pool, projectId)
    await emit(10)
    for (let n = 0; n < 3; n++) await complete(pool, await claimOne(), result(503), policy)
    expect((await endpoint(id)).breaker_state).toBe('open')
    expect(await claim(pool, 10, LEASE)).toEqual([]) // seven are due, none is sent

    const cooldownOver = () => pool.query("UPDATE endpoints SET breaker_open_until = now() - interval '1 second'")
    await cooldownOver()
    const probes = (await Promise.all(Array.from({ length: 5 }, () => claim(pool, 10, LEASE)))).flat()
    expect(probes).toHaveLength(1)
    expect((await endpoint(id)).breaker_state).toBe('half_open')

    await complete(pool, probes[0]!, result(503), policy)
    expect((await endpoint(id)).breaker_state).toBe('open') // one failed probe is enough
    await cooldownOver()
    await complete(pool, await claimOne(), result(200), policy)
    expect(await endpoint(id)).toMatchObject({ breaker_state: 'closed', breaker_failures: 0 })
    expect(await claim(pool, 10, LEASE)).toHaveLength(5)
  })

  it('does not affect other endpoints', async () => {
    const bad = await addEndpoint(pool, projectId)
    const good = await addEndpoint(pool, projectId)
    await emit(1)
    await pool.query("UPDATE endpoints SET breaker_state = 'open', breaker_open_until = now() + interval '1 hour' WHERE id = $1", [bad])
    expect((await claim(pool, 10, LEASE)).map((j) => j.endpointId)).toEqual([good])
  })
})
