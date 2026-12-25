import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { transaction } from './db.ts'
import { HttpError } from './errors.ts'
import { hashKey } from './projects.ts'

/**
 * Lets anyone try Hookline without a key. Each visitor gets a private project
 * that is deleted after an hour, so visitors never see or affect each other.
 */
export const DEMO = { minutes: 60, events: 2_000, maxLive: 30, maxNewPerMinute: 10 }

/** Reading is always allowed. Every other route is refused unless it is listed here. */
const WRITES = new Set([
  'POST /v1/deliveries/:id/replay', 'POST /v1/deliveries/replay',
  'POST /v1/lab/setup', 'POST /v1/lab/burst', 'PUT /v1/lab/:id',
])
export function assertDemoMay(method: string, route: string | undefined) {
  if (method === 'GET' || method === 'HEAD' || WRITES.has(`${method} ${route}`)) return
  throw new HttpError(403, 'demo_restricted', 'This is not available in the demo')
}

export async function createDemo(pool: pg.Pool) {
  const apiKey = `hk_demo_${randomBytes(24).toString('hex')}`
  return transaction(pool, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(727003)') // so two visitors can't both take the last place
    const recent = await tx.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM projects
        WHERE demo_expires_at IS NOT NULL AND created_at > now() - interval '1 minute'`)
    if (recent.rows[0]!.count >= DEMO.maxNewPerMinute) {
      throw new HttpError(429, 'demo_busy', 'The demo is busy. Please try again in a minute')
    }
    // When full, the oldest demos end early, so a new visitor is never locked out.
    await tx.query(
      `UPDATE projects SET demo_expires_at = now() WHERE id IN (
         SELECT id FROM projects WHERE demo_expires_at > now() ORDER BY created_at DESC, id OFFSET $1)`,
      [DEMO.maxLive - 1])
    const created = await tx.query<{ id: string; expiresAt: Date }>(
      `INSERT INTO projects (name, demo_expires_at, demo_events_left)
       VALUES ('Demo', now() + $1 * interval '1 minute', $2) RETURNING id, demo_expires_at AS "expiresAt"`,
      [DEMO.minutes, DEMO.events])
    const { id, expiresAt } = created.rows[0]!
    await tx.query('INSERT INTO api_keys (key_hash, project_id) VALUES ($1, $2)', [hashKey(apiKey), id])
    return { id, apiKey, expiresAt }
  })
}

/** Checks and spends in one statement, so parallel requests can't overspend. */
export async function spendDemoEvents(pool: pg.Pool, projectId: string, count: number) {
  const spent = await pool.query(
    'UPDATE projects SET demo_events_left = demo_events_left - $2 WHERE id = $1 AND demo_events_left >= $2', [projectId, count])
  if (!spent.rowCount) {
    throw new HttpError(429, 'demo_limit', `A demo can send ${DEMO.events.toLocaleString('en')} events. Sign out and start a new one to send more`)
  }
}

/** Deletes expired demos and everything in them. Returns what was removed. */
export async function sweepDemos(pool: pg.Pool) {
  const expired = await pool.query<{ projectId: string; endpointId: string | null }>(
    `SELECT p.id AS "projectId", e.id AS "endpointId" FROM projects p LEFT JOIN endpoints e ON e.project_id = p.id
      WHERE p.demo_expires_at <= now()`)
  const projectIds = [...new Set(expired.rows.map((r) => r.projectId))]
  // One at a time keeps each transaction short.
  for (const id of projectIds) await pool.query('DELETE FROM projects WHERE id = $1 AND demo_expires_at <= now()', [id])
  return { projectIds, endpointIds: expired.rows.flatMap((r) => r.endpointId ?? []) }
}
