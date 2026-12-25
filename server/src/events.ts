import { createHash } from 'node:crypto'
import type pg from 'pg'
import { transaction } from './db.ts'
import { HttpError, notFound } from './errors.ts'
import { decodeCursor, page } from './pagination.ts'
import { notify } from './queue.ts'

export interface NewEvent { type: string; data: unknown; idempotencyKey?: string }

/**
 * Stores the event and one delivery per subscribed endpoint in one transaction:
 * once the caller gets a 202, nothing can be lost, and there is no moment at
 * which the event exists without its deliveries.
 */
export async function ingest(pool: pg.Pool, projectId: string, event: NewEvent, maxAttempts: number) {
  const payload = JSON.stringify(event.data)
  const requestHash = createHash('sha256').update(JSON.stringify([event.type, payload])).digest('hex')

  return transaction(pool, async (tx) => {
    // The unique constraint settles races: a concurrent twin waits here, then inserts nothing.
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO events (project_id, type, payload, idempotency_key, request_hash)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (project_id, idempotency_key) DO NOTHING RETURNING id`,
      [projectId, event.type, payload, event.idempotencyKey ?? null, requestHash],
    )
    const id = inserted.rows[0]?.id
    if (!id) {
      const original = await tx.query<{ id: string; request_hash: string }>(
        'SELECT id, request_hash FROM events WHERE project_id = $1 AND idempotency_key = $2',
        [projectId, event.idempotencyKey],
      )
      const row = original.rows[0]!
      if (row.request_hash !== requestHash) {
        throw new HttpError(409, 'idempotency_conflict', 'This Idempotency-Key was already used with a different body')
      }
      return { id: row.id, duplicate: true }
    }

    await tx.query(
      `INSERT INTO deliveries (project_id, event_id, endpoint_id, attempts_left)
       SELECT $1, $2, id, $4 FROM endpoints
        WHERE project_id = $1 AND enabled AND (event_types = '{}' OR $3 = ANY(event_types))`,
      [projectId, id, event.type, maxAttempts],
    )
    await notify(tx, projectId)
    return { id, duplicate: false }
  })
}

export async function listEvents(pool: pg.Pool, projectId: string, query: { type?: string; cursor?: string; limit: number }) {
  const cursor = decodeCursor(query.cursor)
  const { rows } = await pool.query(
    `SELECT e.id, e.type, e.created_at AS "createdAt", e.created_at::text AS "cursorAt",
            count(d.*)::int AS total,
            count(d.*) FILTER (WHERE d.status = 'succeeded')::int AS succeeded,
            count(d.*) FILTER (WHERE d.status = 'dead')::int AS dead
       FROM (SELECT * FROM events
              WHERE project_id = $1 AND ($2::text IS NULL OR type = $2)
                AND ($3::timestamptz IS NULL OR (created_at, id) < ($3, $4::uuid))
              ORDER BY created_at DESC, id DESC LIMIT $5) e
       LEFT JOIN deliveries d ON d.event_id = e.id
      GROUP BY e.id, e.type, e.created_at
      ORDER BY e.created_at DESC, e.id DESC`,
    [projectId, query.type ?? null, cursor?.at ?? null, cursor?.id ?? null, query.limit + 1],
  )
  return page(rows, query.limit)
}

export async function getEvent(pool: pg.Pool, projectId: string, id: string) {
  const event = await pool.query(
    `SELECT id, type, payload, idempotency_key AS "idempotencyKey", created_at AS "createdAt"
       FROM events WHERE id = $1 AND project_id = $2`, [id, projectId])
  if (!event.rows[0]) throw notFound('Event')
  const deliveries = await pool.query(
    `SELECT d.id, d.status, d.attempt_count AS "attemptCount", d.next_attempt_at AS "nextAttemptAt",
            e.id AS "endpointId", e.name AS "endpointName", e.url,
            coalesce((SELECT json_agg(json_build_object(
                'number', a.number, 'ok', a.ok, 'statusCode', a.status_code, 'error', a.error,
                'responseBody', a.response_body, 'durationMs', a.duration_ms, 'createdAt', a.created_at) ORDER BY a.number)
              FROM attempts a WHERE a.delivery_id = d.id), '[]') AS attempts
       FROM deliveries d JOIN endpoints e ON e.id = d.endpoint_id
      WHERE d.event_id = $1 ORDER BY e.name, e.id`, [id])
  return { ...event.rows[0], deliveries: deliveries.rows }
}
