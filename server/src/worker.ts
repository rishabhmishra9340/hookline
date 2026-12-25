import type pg from 'pg'
import { send, type SendResult } from './http-sender.ts'
import { claim, complete, type BreakerPolicy, type Job } from './queue.ts'
import type { RetryPolicy } from './retry.ts'
import { sign } from './signature.ts'

export interface WorkerOptions {
  concurrency: number
  leaseMs: number
  pollMs: number
  requestTimeoutMs: number
  retry: RetryPolicy
  breaker: BreakerPolicy
  allowlist: ReadonlySet<string>
  onError?: (error: unknown) => void
}

export function deliver(job: Job, options: Pick<WorkerOptions, 'requestTimeoutMs' | 'allowlist'>): Promise<SendResult> {
  const body = JSON.stringify({
    id: job.eventId, type: job.eventType, timestamp: job.eventCreatedAt.toISOString(), data: job.payload,
  })
  // Fresh timestamp per attempt; the id stays the same so receivers can deduplicate.
  const timestamp = Math.floor(Date.now() / 1000)
  return send(job.url, {
    'webhook-id': job.eventId,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': sign(job.secret, job.eventId, timestamp, body),
  }, body, { timeoutMs: options.requestTimeoutMs, allowlist: options.allowlist })
}

export class Worker {
  #pool: pg.Pool
  #options: WorkerOptions
  #active = new Set<Promise<void>>()
  #running = false
  #loop: Promise<void> = Promise.resolve()
  #wake: () => void = () => {}
  #nudged = false

  constructor(pool: pg.Pool, options: WorkerOptions) {
    this.#pool = pool
    this.#options = options
  }

  start() {
    this.#running = true
    this.#loop = this.#run()
  }

  /** Look for work now rather than at the next poll. Polling stays as the safety net. */
  nudge() {
    this.#nudged = true
    this.#wake()
  }

  /** Stops claiming, then waits for requests already on the wire. */
  async stop() {
    this.#running = false
    this.nudge()
    await this.#loop
    await Promise.all(this.#active)
  }

  async #run() {
    while (this.#running) {
      this.#nudged = false
      try {
        const jobs = await claim(this.#pool, this.#options.concurrency - this.#active.size, this.#options.leaseMs)
        for (const job of jobs) this.#track(this.#process(job))
      } catch (error) {
        this.#options.onError?.(error) // e.g. the database restarted; try again next poll
        this.#nudged = false
      }
      await this.#sleep()
    }
  }

  async #process(job: Job) {
    const result = await deliver(job, this.#options)
    await complete(this.#pool, job, result, this.#options)
  }

  #track(work: Promise<void>) {
    // If saving the result fails, the lease expires and the delivery is retried.
    const tracked = work.catch((error) => this.#options.onError?.(error)).finally(() => {
      this.#active.delete(tracked)
      this.nudge() // a slot is free
    })
    this.#active.add(tracked)
  }

  #sleep() {
    if (this.#nudged) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.#options.pollMs)
      this.#wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })
  }
}
