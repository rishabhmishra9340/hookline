import { setTimeout as sleep } from 'node:timers/promises'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { z } from 'zod'
import type { Config } from './config.ts'
import { spendDemoEvents } from './demo.ts'
import { createEndpoint, listEndpoints } from './endpoints.ts'
import { notFound } from './errors.ts'
import { ingest } from './events.ts'
import { notify } from './queue.ts'
import { verify } from './signature.ts'

/**
 * Demo receivers that fail on command. They sit behind real HTTP and verify real
 * signatures, so the lab exercises the same path a customer endpoint would.
 * State is in memory and belongs to one process; this is a demo tool.
 */
const MODES = ['healthy', 'flaky', 'slow', 'down'] as const
type Mode = (typeof MODES)[number]
interface Receiver { mode: Mode; accepted: Set<string>; duplicates: number }

const NAMES = ['Billing service', 'Email service', 'Analytics pipeline']
const EVENT_TYPES = ['order.created', 'invoice.paid', 'user.signed_up']
const isLab = (endpoint: { url: string }) => endpoint.url.includes('/lab/receivers/')

export function createLab(pool: pg.Pool, config: Config, onWork: () => void) {
  const receivers = new Map<string, Receiver>()
  const receiver = (id: string): Receiver => {
    let found = receivers.get(id)
    if (!found) receivers.set(id, (found = { mode: 'healthy', accepted: new Set(), duplicates: 0 }))
    return found
  }
  const describe = (e: { id: string; name: string }) => {
    const r = receiver(e.id)
    return { id: e.id, name: e.name, mode: r.mode, accepted: r.accepted.size, duplicates: r.duplicates }
  }

  /** Creates whichever of the three receivers are missing. */
  async function setup(projectId: string) {
    const existing = (await listEndpoints(pool, projectId)).filter(isLab)
    for (const name of NAMES) {
      if (existing.some((e) => e.name === name)) continue
      const base = `http://127.0.0.1:${config.port}/lab/receivers/`
      const created = await createEndpoint(pool, projectId,
        { name, url: base, eventTypes: [], maxInFlight: 5 }, config.privateTargetAllowlist)
      await pool.query('UPDATE endpoints SET url = $2 WHERE id = $1', [created.id, base + created.id])
      existing.push(created)
    }
    return existing.map(describe)
  }

  /** Mounted without API-key auth: a receiver trusts the signature instead. */
  async function receiverRoutes(app: FastifyInstance) {
    // Signatures cover the exact bytes sent, so keep the body as raw text.
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => done(null, body))
    app.post('/lab/receivers/:id', async (request, reply) => {
      const id = z.object({ id: z.uuid() }).parse(request.params).id
      const found = await pool.query<{ secret: string }>('SELECT secret FROM endpoints WHERE id = $1', [id])
      const secret = found.rows[0]?.secret
      if (!secret) throw notFound('Receiver')
      const header = (name: string) => request.headers[name] as string | undefined
      const eventId = header('webhook-id')
      const signed = verify(secret, {
        id: eventId, timestamp: header('webhook-timestamp'), signature: header('webhook-signature'),
      }, request.body as string)
      if (!signed || !eventId) return reply.code(401).send({ error: 'bad signature' })

      const state = receiver(id)
      if (state.mode === 'down') return reply.code(503).send({ error: 'service unavailable' })
      if (state.mode === 'flaky' && Math.random() < 0.5) return reply.code(500).send({ error: 'random failure' })
      await sleep(state.mode === 'slow' ? 2_000 : 20 + Math.random() * 80)
      if (state.accepted.has(eventId)) state.duplicates += 1
      else state.accepted.add(eventId)
      return { received: true }
    })
  }

  /** Mounted inside the authenticated API. */
  async function controlRoutes(app: FastifyInstance) {
    app.get('/lab', async (request) => (await listEndpoints(pool, request.projectId)).filter(isLab).map(describe))

    app.post('/lab/setup', async (request) => setup(request.projectId))

    app.put('/lab/:id', async (request) => {
      const { id } = z.object({ id: z.uuid() }).parse(request.params)
      const { mode } = z.object({ mode: z.enum(MODES) }).parse(request.body)
      const endpoint = (await listEndpoints(pool, request.projectId)).filter(isLab).find((e) => e.id === id)
      if (!endpoint) throw notFound('Receiver')
      receiver(id).mode = mode
      await notify(pool, request.projectId)
      return describe(endpoint)
    })

    app.post('/lab/burst', async (request, reply) => {
      const { count } = z.object({ count: z.number().int().min(1).max(500) }).parse(request.body)
      if (request.isDemo) await spendDemoEvents(pool, request.projectId, count)
      let next = 0
      await Promise.all(Array.from({ length: 5 }, async () => {
        while (next < count) {
          const n = next++
          await ingest(pool, request.projectId, {
            type: EVENT_TYPES[n % EVENT_TYPES.length]!,
            data: { reference: `demo-${n + 1}`, amount: 100 + Math.floor(Math.random() * 9_900), currency: 'USD' },
          }, config.maxAttempts)
        }
      }))
      onWork()
      return reply.code(202).send({ sent: count })
    })
  }

  const forget = (ids: string[]) => { for (const id of ids) receivers.delete(id) }

  return { receiverRoutes, controlRoutes, setup, forget }
}
