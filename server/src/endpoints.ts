import type pg from 'pg'
import { HttpError, notFound } from './errors.ts'
import { notify } from './queue.ts'
import { createSecret } from './signature.ts'
import { assertTargetUrl, BlockedTargetError } from './ssrf.ts'

const COLUMNS = `e.id, e.name, e.url, e.event_types AS "eventTypes", e.enabled, e.max_in_flight AS "maxInFlight",
  e.breaker_state AS "breakerState", e.breaker_open_until AS "breakerOpenUntil", e.created_at AS "createdAt"`

export interface EndpointInput { name: string; url: string; eventTypes: string[]; maxInFlight: number }

function checkUrl(url: string, allowlist: ReadonlySet<string>) {
  try {
    assertTargetUrl(new URL(url), allowlist)
  } catch (error) {
    if (error instanceof BlockedTargetError) throw new HttpError(400, 'blocked_url', error.message)
    throw error
  }
}

export async function listEndpoints(pool: pg.Pool, projectId: string) {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS},
            count(d.*) FILTER (WHERE d.status = 'pending')::int AS pending,
            count(d.*) FILTER (WHERE d.status = 'in_flight')::int AS "inFlight",
            count(d.*) FILTER (WHERE d.status = 'dead')::int AS dead
       FROM endpoints e
       LEFT JOIN deliveries d ON d.endpoint_id = e.id AND d.status <> 'succeeded'
      WHERE e.project_id = $1 GROUP BY e.id ORDER BY e.created_at, e.id`, [projectId])
  return rows
}

/** The only response that ever includes the signing secret. */
export async function createEndpoint(pool: pg.Pool, projectId: string, input: EndpointInput, allowlist: ReadonlySet<string>) {
  checkUrl(input.url, allowlist)
  const { rows } = await pool.query(
    `INSERT INTO endpoints AS e (project_id, name, url, secret, event_types, max_in_flight)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}, secret`,
    [projectId, input.name, input.url, createSecret(), input.eventTypes, input.maxInFlight],
  )
  await notify(pool, projectId)
  return rows[0]
}

export async function updateEndpoint(
  pool: pg.Pool, projectId: string, id: string,
  patch: Partial<EndpointInput> & { enabled?: boolean }, allowlist: ReadonlySet<string>,
) {
  if (patch.url) checkUrl(patch.url, allowlist)
  // Re-enabling or changing the URL is a fresh start, so the old failures no longer count.
  const { rows } = await pool.query(
    `UPDATE endpoints e SET
        name = coalesce($3, name), url = coalesce($4, url), event_types = coalesce($5, event_types),
        max_in_flight = coalesce($6, max_in_flight), enabled = coalesce($7, enabled),
        breaker_state      = CASE WHEN $8 THEN 'closed' ELSE breaker_state END,
        breaker_failures   = CASE WHEN $8 THEN 0 ELSE breaker_failures END,
        breaker_open_until = CASE WHEN $8 THEN NULL ELSE breaker_open_until END
      WHERE id = $1 AND project_id = $2 RETURNING ${COLUMNS}`,
    [id, projectId, patch.name ?? null, patch.url ?? null, patch.eventTypes ?? null, patch.maxInFlight ?? null,
      patch.enabled ?? null, patch.enabled === true || patch.url !== undefined],
  )
  if (!rows[0]) throw notFound('Endpoint')
  await notify(pool, projectId)
  return rows[0]
}

export async function deleteEndpoint(pool: pg.Pool, projectId: string, id: string) {
  const result = await pool.query('DELETE FROM endpoints WHERE id = $1 AND project_id = $2', [id, projectId])
  if (!result.rowCount) throw notFound('Endpoint')
  await notify(pool, projectId)
}
