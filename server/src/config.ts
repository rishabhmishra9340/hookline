import { z } from 'zod'

const DEV_API_KEY = 'hk_dev_local_only'

const Env = z.object({
  NODE_ENV: z.string().default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().default(4000),
  /** Unset in development: a real Postgres is started from node_modules. */
  DATABASE_URL: z.string().optional(),
  DEV_DATABASE_PORT: z.coerce.number().int().default(54330),
  DEV_DATABASE_DIR: z.string().default('pg'),
  BOOTSTRAP_API_KEY: z.string().min(16).optional(),
  /** Comma-separated host:port pairs exempt from the private-network block. */
  PRIVATE_TARGET_ALLOWLIST: z.string().default(''),
  /** Demo receivers and load generator. */
  LAB_ENABLED: z.stringbool().optional(),
  /** Lets visitors start a private, temporary demo without a key. */
  DEMO_ENABLED: z.stringbool().default(false),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(50),
  MAX_ATTEMPTS: z.coerce.number().int().min(1).optional(),
  RETRY_BASE_MS: z.coerce.number().int().min(1).default(1_000),
  RETRY_CAP_MS: z.coerce.number().int().min(1).default(3_600_000),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),
  BREAKER_THRESHOLD: z.coerce.number().int().min(1).default(5),
  BREAKER_COOLDOWN_MS: z.coerce.number().int().min(1).default(15_000),
})

export function loadConfig(source: NodeJS.ProcessEnv = process.env) {
  const env = Env.parse(source)
  const production = env.NODE_ENV === 'production'
  if (production && !env.DATABASE_URL) throw new Error('DATABASE_URL is required in production')
  if (production && !env.BOOTSTRAP_API_KEY) throw new Error('BOOTSTRAP_API_KEY is required in production')

  const lab = env.LAB_ENABLED ?? !production
  if (env.DEMO_ENABLED && !lab) throw new Error('DEMO_ENABLED needs LAB_ENABLED')
  const allow = env.PRIVATE_TARGET_ALLOWLIST.split(',').map((s) => s.trim()).filter(Boolean)
  // The lab receivers live on this same server, so they need one precise exemption.
  if (lab) allow.push(`127.0.0.1:${env.PORT}`)

  return {
    production,
    host: env.HOST,
    port: env.PORT,
    databaseUrl: env.DATABASE_URL,
    devDatabase: { port: env.DEV_DATABASE_PORT, dir: env.DEV_DATABASE_DIR },
    apiKey: env.BOOTSTRAP_API_KEY ?? DEV_API_KEY,
    lab,
    demo: env.DEMO_ENABLED,
    privateTargetAllowlist: new Set(allow),
    maxAttempts: env.MAX_ATTEMPTS ?? (production ? 8 : 4), // short in development so dead letters are easy to see
    worker: {
      concurrency: env.WORKER_CONCURRENCY,
      requestTimeoutMs: env.REQUEST_TIMEOUT_MS,
      // Must outlive the slowest request, or a healthy delivery would be sent twice.
      leaseMs: env.REQUEST_TIMEOUT_MS + 15_000,
      pollMs: 250,
    },
    retry: { baseMs: env.RETRY_BASE_MS, capMs: env.RETRY_CAP_MS },
    breaker: { threshold: env.BREAKER_THRESHOLD, cooldownMs: env.BREAKER_COOLDOWN_MS },
  }
}

export type Config = ReturnType<typeof loadConfig>
