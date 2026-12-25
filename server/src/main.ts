import pg from 'pg'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { migrate } from './db.ts'
import { createProject } from './projects.ts'
import { Realtime } from './realtime.ts'
import { Worker } from './worker.ts'

const config = loadConfig()
let stopping = false
// Connections dropping while we shut down are expected.
const logError = (error: unknown) => { if (!stopping) console.error('[hookline]', error) }

const devDatabase = config.databaseUrl ? null : await (await import('./dev-database.ts')).startDevDatabase(config.devDatabase)
const databaseUrl = config.databaseUrl ?? devDatabase!.url

const pool = new pg.Pool({ connectionString: databaseUrl, max: 20 })
pool.on('error', logError) // an idle connection dropping must not crash the process
await migrate(pool)
await createProject(pool, 'Default project', config.apiKey)

const realtime = new Realtime(databaseUrl, logError)
await realtime.start()
const worker = new Worker(pool, {
  ...config.worker, retry: config.retry, breaker: config.breaker,
  allowlist: config.privateTargetAllowlist, onError: logError,
})
const app = createApp({ pool, config, realtime, onWork: () => worker.nudge(), logger: true })
await app.listen({ host: config.host, port: config.port })
worker.start()

console.log(`Hookline API on http://${config.host}:${config.port}`)
if (!config.production) console.log(`Development API key: ${config.apiKey}`)

async function shutdown() {
  if (stopping) return
  stopping = true
  // Finish deliveries first: in lab mode their receivers are served by this same app.
  await worker.stop()
  await app.close()
  await realtime.stop()
  await pool.end()
  await devDatabase?.stop()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
