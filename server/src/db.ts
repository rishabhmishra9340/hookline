import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

export type Queryable = Pick<pg.ClientBase, 'query'>

/** One round trip at a time inside a transaction; rolls back on any throw. */
export async function transaction<T>(pool: pg.Pool, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

const MIGRATIONS = new URL('../migrations/', import.meta.url)

export async function migrate(pool: pg.Pool): Promise<void> {
  const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort()
  await transaction(pool, async (tx) => {
    // Several instances may boot together; only one may migrate.
    await tx.query('SELECT pg_advisory_xact_lock(727001)')
    await tx.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY)')
    const done = await tx.query<{ name: string }>('SELECT name FROM migrations')
    const applied = new Set(done.rows.map((r) => r.name))
    for (const file of files) {
      if (applied.has(file)) continue
      await tx.query(await readFile(new URL(file, MIGRATIONS), 'utf8'))
      await tx.query('INSERT INTO migrations (name) VALUES ($1)', [file])
    }
  })
}
