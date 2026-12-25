import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { inject } from 'vitest'
import { migrate } from '../../src/db.ts'
import type { SendResult } from '../../src/http-sender.ts'
import { createProject } from '../../src/projects.ts'

export async function createDatabase() {
  const admin = new pg.Client({ connectionString: inject('postgresUrl') })
  await admin.connect()
  const name = `t_${randomUUID().replaceAll('-', '')}`
  await admin.query(`CREATE DATABASE ${name}`)
  await admin.end()
  const url = new URL(inject('postgresUrl'))
  url.pathname = `/${name}`
  const pool = new pg.Pool({ connectionString: url.href, max: 20 })
  await migrate(pool)
  return { pool, url: url.href }
}

export async function newProject(pool: pg.Pool) {
  const apiKey = `hk_test_${randomUUID()}`
  return { apiKey, id: await createProject(pool, 'test', apiKey) }
}

export async function addEndpoint(pool: pg.Pool, projectId: string, fields: { url?: string; eventTypes?: string[]; maxInFlight?: number } = {}) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO endpoints (project_id, name, url, secret, event_types, max_in_flight)
     VALUES ($1, 'e', $2, 'whsec_c2VjcmV0', $3, $4) RETURNING id`,
    [projectId, fields.url ?? 'http://example.com', fields.eventTypes ?? [], fields.maxInFlight ?? 5])
  return rows[0]!.id
}

export const result = (statusCode: number): SendResult => ({
  ok: statusCode < 300, statusCode, error: null, responseBody: '', retryAfterMs: null, durationMs: 5,
})
