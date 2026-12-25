import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

/** Runs a real Postgres from node_modules, so a clone needs no Docker and no setup. */
export async function startDevDatabase({ port, dir }: { port: number; dir: string }) {
  const url = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`
  // If the last run was killed, its Postgres is still up and holds the data directory.
  if (await canConnect(url)) return { url, stop: async () => {} }

  const { default: EmbeddedPostgres } = await import('embedded-postgres')
  const databaseDir = fileURLToPath(new URL(`../../.data/${dir}`, import.meta.url))
  const server = new EmbeddedPostgres({
    databaseDir, port, user: 'postgres', password: 'postgres', persistent: true,
    onLog: () => {},
    onError: (message) => { if (message) console.error(message) },
  })
  if (!existsSync(`${databaseDir}/PG_VERSION`)) await server.initialise()
  await server.start()
  return { url, stop: () => server.stop() }
}

async function canConnect(url: string): Promise<boolean> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1_000 })
  try {
    await client.connect()
    return true
  } catch {
    return false
  } finally {
    await client.end().catch(() => {})
  }
}
