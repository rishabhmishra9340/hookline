import { createHash } from 'node:crypto'
import type pg from 'pg'
import { transaction } from './db.ts'

const hashKey = (key: string) => createHash('sha256').update(key).digest('hex')

export async function createProject(pool: pg.Pool, name: string, apiKey: string): Promise<string> {
  return transaction(pool, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(727002)') // instances booting together
    const existing = await tx.query<{ id: string }>('SELECT project_id AS id FROM api_keys WHERE key_hash = $1', [hashKey(apiKey)])
    if (existing.rows[0]) return existing.rows[0].id
    const created = await tx.query<{ id: string }>('INSERT INTO projects (name) VALUES ($1) RETURNING id', [name])
    const id = created.rows[0]!.id
    await tx.query('INSERT INTO api_keys (key_hash, project_id) VALUES ($1, $2)', [hashKey(apiKey), id])
    return id
  })
}

export async function authenticate(pool: pg.Pool, header: string | undefined): Promise<string | null> {
  const key = /^Bearer (\S+)$/i.exec(header ?? '')?.[1]
  if (!key) return null
  const found = await pool.query<{ id: string }>('SELECT project_id AS id FROM api_keys WHERE key_hash = $1', [hashKey(key)])
  return found.rows[0]?.id ?? null
}
