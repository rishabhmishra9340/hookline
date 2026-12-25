import type { ServerResponse } from 'node:http'
import pg from 'pg'
import { CHANNEL } from './queue.ts'

const COALESCE_MS = 250

/**
 * Tells open dashboards that something changed, over Server-Sent Events.
 * Uses Postgres LISTEN/NOTIFY, so a dashboard connected to instance A sees work
 * done by instance B. Only a "changed" signal is sent and the browser refetches:
 * a missed message then costs a moment of staleness, never a wrong screen.
 */
export class Realtime {
  #databaseUrl: string
  #onError: (error: unknown) => void
  #clients = new Map<string, Set<ServerResponse>>()
  #pending = new Map<string, NodeJS.Timeout>()
  #listener: pg.Client | null = null
  #reconnect: NodeJS.Timeout | undefined
  #heartbeat: NodeJS.Timeout | undefined
  #closed = false

  constructor(databaseUrl: string, onError: (error: unknown) => void) {
    this.#databaseUrl = databaseUrl
    this.#onError = onError
  }

  async start() {
    await this.#listen()
    // Comments keep proxies from closing an idle stream.
    this.#heartbeat = setInterval(() => {
      for (const set of this.#clients.values()) for (const client of set) client.write(': ping\n\n')
    }, 20_000)
  }

  async #listen() {
    // LISTEN needs its own connection; a pooled one would be handed to other queries.
    const listener = new pg.Client({ connectionString: this.#databaseUrl })
    let lost = false
    const onLost = (error?: unknown) => {
      if (lost || this.#closed) return
      lost = true
      if (error) this.#onError(error)
      listener.end().catch(() => {})
      this.#reconnect = setTimeout(() => void this.#listen(), 1_000)
    }
    listener.on('error', onLost)
    listener.on('end', () => onLost())
    listener.on('notification', (message) => { if (message.payload) this.#signal(message.payload) })
    try {
      await listener.connect()
      await listener.query(`LISTEN ${CHANNEL}`)
      this.#listener = listener
      for (const projectId of this.#clients.keys()) this.#signal(projectId) // catch up after a gap
    } catch (error) {
      onLost(error)
    }
  }

  /** A burst of a thousand deliveries becomes four messages a second, not a thousand. */
  #signal(projectId: string) {
    if (!this.#clients.has(projectId) || this.#pending.has(projectId)) return
    this.#pending.set(projectId, setTimeout(() => {
      this.#pending.delete(projectId)
      for (const client of this.#clients.get(projectId) ?? []) client.write('data: changed\n\n')
    }, COALESCE_MS))
  }

  subscribe(projectId: string, response: ServerResponse) {
    response.writeHead(200, {
      'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no',
      // Otherwise a stream ended during shutdown can return to keep-alive just after
      // idle sockets were swept, and server.close() waits on it.
      connection: 'close',
    })
    response.write('data: changed\n\n')
    const set = this.#clients.get(projectId) ?? new Set()
    this.#clients.set(projectId, set.add(response))
    response.on('close', () => {
      set.delete(response)
      if (set.size === 0 && this.#clients.get(projectId) === set) this.#clients.delete(projectId)
    })
  }

  disconnect(projectId: string) {
    for (const client of this.#clients.get(projectId) ?? []) client.end()
  }

  disconnectAll() {
    for (const set of this.#clients.values()) for (const client of set) client.end()
  }

  async stop() {
    this.#closed = true
    clearInterval(this.#heartbeat)
    clearTimeout(this.#reconnect)
    for (const timer of this.#pending.values()) clearTimeout(timer)
    this.disconnectAll()
    await this.#listener?.end().catch(() => {})
  }
}
