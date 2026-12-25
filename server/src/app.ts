import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyError } from 'fastify'
import type pg from 'pg'
import { z } from 'zod'
import type { Config } from './config.ts'
import { assertDemoMay, createDemo, sweepDemos } from './demo.ts'
import { listDeliveries, replay } from './deliveries.ts'
import { createEndpoint, deleteEndpoint, listEndpoints, updateEndpoint } from './endpoints.ts'
import { HttpError, notFound } from './errors.ts'
import { getEvent, ingest, listEvents } from './events.ts'
import { createLab } from './lab.ts'
import { authenticate } from './projects.ts'
import type { Realtime } from './realtime.ts'
import { getStats } from './stats.ts'

declare module 'fastify' {
  interface FastifyRequest { projectId: string; isDemo: boolean }
}

const EventType = z.string().min(1).max(100).regex(/^[\w-]+(\.[\w-]+)*$/, 'Use a dotted name such as order.created')
const Id = z.object({ id: z.uuid() })
const Paging = { cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25) }
const EndpointBody = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.url({ protocol: /^https?$/ }).max(2_000),
  eventTypes: z.array(EventType).max(50),
  maxInFlight: z.number().int().min(1).max(100),
})

export interface AppDeps { pool: pg.Pool; config: Config; realtime: Realtime; onWork: () => void; logger?: boolean }

export function createApp({ pool, config, realtime, onWork, logger = false }: AppDeps) {
  const app = Fastify({ logger: logger && { level: 'warn' }, bodyLimit: 256 * 1024 })

  app.setErrorHandler((error: FastifyError | HttpError | z.ZodError, request, reply) => {
    if (error instanceof z.ZodError) {
      const issue = error.issues[0]
      const path = issue?.path.join('.')
      return reply.code(400).send({ error: { code: 'invalid_request', message: `${path ? `${path}: ` : ''}${issue?.message}` } })
    }
    const status = error.statusCode ?? 500
    if (status >= 500) {
      request.log.error(error)
      return reply.code(500).send({ error: { code: 'internal', message: 'Something went wrong' } })
    }
    return reply.code(status).send({ error: { code: error.code, message: error.message } })
  })

  app.get('/healthz', async () => {
    await pool.query('SELECT 1')
    return { ok: true }
  })

  const lab = config.lab ? createLab(pool, config, onWork) : null
  if (lab) app.register(lab.receiverRoutes)

  // Always answers, so the sign-in page can ask without causing an error.
  app.get('/v1/demo', async () => ({ enabled: config.demo }))
  if (lab && config.demo) {
    app.post('/v1/demo', async (_request, reply) => {
      const { id, apiKey, expiresAt } = await createDemo(pool)
      await lab.setup(id)
      return reply.code(201).send({ apiKey, expiresAt })
    })
    const sweep = async () => {
      try {
        const swept = await sweepDemos(pool)
        lab.forget(swept.endpointIds)
        for (const id of swept.projectIds) realtime.disconnect(id)
      } catch (error) {
        app.log.error(error) // tried again in a minute
      }
    }
    let timer: NodeJS.Timeout | undefined
    app.addHook('onReady', async () => {
      await sweep() // demos that expired while the server was asleep
      timer = setInterval(() => void sweep(), 60_000)
    })
    app.addHook('onClose', async () => clearInterval(timer))
  }

  app.register(async (api) => {
    api.decorateRequest('projectId', '')
    api.decorateRequest('isDemo', false)
    api.addHook('onRequest', async (request) => {
      const project = await authenticate(pool, request.headers.authorization)
      if (!project) throw new HttpError(401, 'unauthorized', 'Missing or invalid API key')
      if (project.demo) assertDemoMay(request.method, request.routeOptions.url)
      request.projectId = project.id
      request.isDemo = project.demo
    })

    api.post('/events', async (request, reply) => {
      const body = z.object({ type: EventType, data: z.record(z.string(), z.unknown()) }).parse(request.body)
      const idempotencyKey = z.string().min(1).max(200).optional().parse(request.headers['idempotency-key'])
      const result = await ingest(pool, request.projectId, { ...body, idempotencyKey }, config.maxAttempts)
      if (!result.duplicate) onWork()
      return reply.code(result.duplicate ? 200 : 202).send(result)
    })
    api.get('/events', async (request) =>
      listEvents(pool, request.projectId, z.object({ type: EventType.optional(), ...Paging }).parse(request.query)))
    api.get('/events/:id', async (request) => getEvent(pool, request.projectId, Id.parse(request.params).id))

    api.get('/deliveries', async (request) => listDeliveries(pool, request.projectId, z.object({
      status: z.enum(['pending', 'in_flight', 'succeeded', 'dead']).optional(), endpointId: z.uuid().optional(), ...Paging,
    }).parse(request.query)))
    api.post('/deliveries/:id/replay', async (request) => {
      const replayed = await replay(pool, request.projectId, { deliveryId: Id.parse(request.params).id }, config.maxAttempts)
      if (!replayed) throw notFound('Dead delivery')
      onWork()
      return { replayed }
    })
    api.post('/deliveries/replay', async (request) => {
      const { endpointId } = z.object({ endpointId: z.uuid().optional() }).parse(request.body)
      const replayed = await replay(pool, request.projectId, { endpointId }, config.maxAttempts)
      onWork()
      return { replayed }
    })

    api.get('/endpoints', async (request) => listEndpoints(pool, request.projectId))
    api.post('/endpoints', async (request, reply) => {
      const input = EndpointBody.extend({
        eventTypes: EndpointBody.shape.eventTypes.default([]), maxInFlight: EndpointBody.shape.maxInFlight.default(5),
      }).parse(request.body)
      return reply.code(201).send(await createEndpoint(pool, request.projectId, input, config.privateTargetAllowlist))
    })
    api.patch('/endpoints/:id', async (request) => {
      const patch = EndpointBody.partial().extend({ enabled: z.boolean().optional() }).parse(request.body)
      const updated = await updateEndpoint(pool, request.projectId, Id.parse(request.params).id, patch, config.privateTargetAllowlist)
      onWork()
      return updated
    })
    api.delete('/endpoints/:id', async (request, reply) => {
      await deleteEndpoint(pool, request.projectId, Id.parse(request.params).id)
      return reply.code(204).send()
    })

    api.get('/stats', async (request) => getStats(pool, request.projectId))
    api.get('/stream', (request, reply) => {
      reply.hijack()
      realtime.subscribe(request.projectId, reply.raw)
    })
    if (lab) await api.register(lab.controlRoutes)
  }, { prefix: '/v1' })

  // Open streams would otherwise keep close() waiting forever.
  app.addHook('preClose', async () => realtime.disconnectAll())

  const web = fileURLToPath(new URL('../../web/dist', import.meta.url))
  if (existsSync(web)) {
    app.register(fastifyStatic, { root: web })
    app.setNotFoundHandler((request, reply) => {
      const isPage = request.method === 'GET' && !/^\/(v1|lab\/)/.test(request.url)
      if (isPage) return reply.sendFile('index.html') // client-side routes
      return reply.code(404).send({ error: { code: 'not_found', message: 'Route not found' } })
    })
  }
  return app
}
