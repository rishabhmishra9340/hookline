import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { transaction } from './db.ts'
import type { SendResult } from './http-sender.ts'
import { nextDelayMs, type RetryPolicy } from './retry.ts'

export interface Job {
  id: string
  attemptNumber: number
  attemptsLeft: number
  lockToken: string
  eventId: string
  eventType: string
  eventCreatedAt: Date
  payload: unknown
  projectId: string
  endpointId: string
  url: string
  secret: string
}

/** Ready to run: due, or abandoned by a worker that died mid-request. */
const READY = `(
  (d.status = 'pending'   AND d.next_attempt_at <= now()) OR
  (d.status = 'in_flight' AND d.locked_until    <= now())
)`

/**
 * Claims up to `limit` deliveries. Safe to call from any number of processes.
 *
 * Step 1 locks the endpoints that have work. SKIP LOCKED means competing workers
 * take different endpoints instead of queueing behind each other.
 *
 * Step 2 is a separate statement on purpose. In READ COMMITTED every statement
 * gets a new snapshot, so the in-flight count includes whatever the previous
 * lock holder just committed. As one statement, the count could be stale and
 * max_in_flight could be exceeded.
 *
 * Ordering by position-within-endpoint makes it round-robin: one endpoint with
 * a huge backlog cannot starve the others.
 */
export async function claim(pool: pg.Pool, limit: number, leaseMs: number): Promise<Job[]> {
  if (limit <= 0) return []
  return transaction(pool, async (tx) => {
    const locked = await tx.query<{ id: string }>(
      `SELECT e.id FROM endpoints e
        WHERE e.enabled
          AND (e.breaker_state <> 'open' OR e.breaker_open_until <= now())
          AND EXISTS (SELECT 1 FROM deliveries d WHERE d.endpoint_id = e.id AND ${READY})
        FOR UPDATE OF e SKIP LOCKED`,
    )
    if (locked.rows.length === 0) return []

    const claimed = await tx.query<Job>(
      `WITH capacity AS (
         SELECT e.id,
                -- An endpoint that is not healthy gets one probe, not a full batch.
                CASE WHEN e.breaker_state = 'closed' THEN e.max_in_flight ELSE 1 END
                  - (SELECT count(*) FROM deliveries f
                      WHERE f.endpoint_id = e.id AND f.status = 'in_flight' AND f.locked_until > now()) AS free
           FROM endpoints e WHERE e.id = ANY($1)
       ), candidates AS (
         SELECT ready.id, ready.position
           FROM capacity c
           CROSS JOIN LATERAL (
             SELECT d.id, d.next_attempt_at, row_number() OVER (ORDER BY d.next_attempt_at) AS position
               FROM deliveries d
              WHERE d.endpoint_id = c.id AND ${READY}
              ORDER BY d.next_attempt_at
              LIMIT greatest(c.free, 0)
           ) ready
          ORDER BY ready.position, ready.next_attempt_at
          LIMIT $2
       ), taken AS (
         UPDATE deliveries d
            SET status = 'in_flight', lock_token = $3,
                locked_until = now() + $4 * interval '1 millisecond',
                attempt_count = attempt_count + 1, attempts_left = attempts_left - 1
           FROM candidates c
          WHERE d.id = c.id AND ${READY}
         RETURNING d.*
       ), probing AS (
         UPDATE endpoints SET breaker_state = 'half_open'
          WHERE breaker_state = 'open' AND id IN (SELECT endpoint_id FROM taken)
       )
       SELECT t.id, t.attempt_count AS "attemptNumber", t.attempts_left AS "attemptsLeft",
              t.lock_token AS "lockToken", t.project_id AS "projectId", t.endpoint_id AS "endpointId",
              ev.id AS "eventId", ev.type AS "eventType", ev.created_at AS "eventCreatedAt", ev.payload,
              e.url, e.secret
         FROM taken t JOIN events ev ON ev.id = t.event_id JOIN endpoints e ON e.id = t.endpoint_id`,
      [locked.rows.map((r) => r.id), limit, randomUUID(), leaseMs],
    )
    return claimed.rows
  })
}

export interface BreakerPolicy { threshold: number; cooldownMs: number }
export type Outcome = 'succeeded' | 'retrying' | 'dead' | 'stale'

/**
 * Records an attempt and decides what happens next, in one transaction.
 * The lock token is a fencing token: if this worker stalled past its lease and
 * another took over, its late result matches no row and is dropped.
 */
export async function complete(
  pool: pg.Pool,
  job: Job,
  result: SendResult,
  policy: { retry: RetryPolicy; breaker: BreakerPolicy },
): Promise<Outcome> {
  // 410 is the receiver saying "stop for good".
  const gone = result.statusCode === 410
  const outcome = result.ok ? 'succeeded' : gone || job.attemptsLeft <= 0 ? 'dead' : 'retrying'

  return transaction(pool, async (tx) => {
    // Endpoint before delivery, the same order as claim(), so the two cannot deadlock.
    await tx.query('SELECT 1 FROM endpoints WHERE id = $1 FOR UPDATE', [job.endpointId])
    const updated = await tx.query(
      `UPDATE deliveries
          SET status = $3, lock_token = NULL, locked_until = NULL,
              next_attempt_at = now() + $4 * interval '1 millisecond',
              completed_at = CASE WHEN $3 = 'pending' THEN NULL ELSE now() END
        WHERE id = $1 AND lock_token = $2`,
      [
        job.id, job.lockToken,
        outcome === 'retrying' ? 'pending' : outcome,
        outcome === 'retrying' ? nextDelayMs(job.attemptNumber, result.retryAfterMs, policy.retry) : 0,
      ],
    )
    if (updated.rowCount === 0) return 'stale'

    await tx.query(
      `INSERT INTO attempts (project_id, delivery_id, number, ok, status_code, error, response_body, duration_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [job.projectId, job.id, job.attemptNumber, result.ok, result.statusCode, result.error, result.responseBody, result.durationMs],
    )

    if (result.ok) {
      await tx.query(
        `UPDATE endpoints SET breaker_state = 'closed', breaker_failures = 0, breaker_open_until = NULL
          WHERE id = $1 AND (breaker_state <> 'closed' OR breaker_failures > 0)`,
        [job.endpointId],
      )
    } else {
      // Late failures from requests sent before the breaker opened don't extend the cooldown.
      await tx.query(
        `UPDATE endpoints
            SET enabled = enabled AND NOT $4,
                breaker_failures = breaker_failures + 1,
                breaker_state = CASE WHEN trips THEN 'open' ELSE breaker_state END,
                breaker_open_until = CASE WHEN trips THEN now() + $3 * interval '1 millisecond' ELSE breaker_open_until END
           FROM (SELECT id AS trip_id,
                        breaker_state = 'half_open' OR (breaker_state = 'closed' AND breaker_failures + 1 >= $2) AS trips
                   FROM endpoints WHERE id = $1) t
          WHERE id = t.trip_id`,
        [job.endpointId, policy.breaker.threshold, policy.breaker.cooldownMs, gone],
      )
    }
    await notify(tx, job.projectId)
    return outcome
  })
}

export const CHANNEL = 'hookline'

/** Delivered by Postgres only if the transaction commits, and to every instance. */
export async function notify(tx: Pick<pg.ClientBase, 'query'>, projectId: string): Promise<void> {
  await tx.query('SELECT pg_notify($1, $2)', [CHANNEL, projectId])
}
