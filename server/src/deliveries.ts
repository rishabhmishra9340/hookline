import type pg from 'pg'
import { decodeCursor, page } from './pagination.ts'
import { notify } from './queue.ts'

export async function listDeliveries(
  pool: pg.Pool, projectId: string,
  query: { status?: string; endpointId?: string; cursor?: string; limit: number },
) {
  const cursor = decodeCursor(query.cursor)
  const { rows } = await pool.query(
    `SELECT d.id, d.event_id AS "eventId", d.status, d.attempt_count AS "attemptCount",
            d.created_at AS "createdAt", d.created_at::text AS "cursorAt",
            ev.type AS "eventType", e.name AS "endpointName",
            last.status_code AS "lastStatusCode", last.error AS "lastError"
       FROM deliveries d
       JOIN events ev ON ev.id = d.event_id
       JOIN endpoints e ON e.id = d.endpoint_id
       LEFT JOIN LATERAL (SELECT status_code, error FROM attempts WHERE delivery_id = d.id ORDER BY number DESC LIMIT 1) last ON true
      WHERE d.project_id = $1
        AND ($2::text IS NULL OR d.status = $2)
        AND ($3::uuid IS NULL OR d.endpoint_id = $3)
        AND ($4::timestamptz IS NULL OR (d.created_at, d.id) < ($4, $5::uuid))
      ORDER BY d.created_at DESC, d.id DESC LIMIT $6`,
    [projectId, query.status ?? null, query.endpointId ?? null, cursor?.at ?? null, cursor?.id ?? null, query.limit + 1],
  )
  return page(rows, query.limit)
}

/** Puts dead deliveries back in the queue. History is kept: attempt numbers carry on. */
export async function replay(
  pool: pg.Pool, projectId: string, filter: { deliveryId?: string; endpointId?: string }, maxAttempts: number,
): Promise<number> {
  const result = await pool.query(
    `UPDATE deliveries
        SET status = 'pending', attempts_left = $4, next_attempt_at = now(), completed_at = NULL
      WHERE project_id = $1 AND status = 'dead'
        AND ($2::uuid IS NULL OR id = $2) AND ($3::uuid IS NULL OR endpoint_id = $3)`,
    [projectId, filter.deliveryId ?? null, filter.endpointId ?? null, maxAttempts],
  )
  if (result.rowCount) await notify(pool, projectId)
  return result.rowCount ?? 0
}
