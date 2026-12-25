import { defineConfig } from '@playwright/test'

/** Runs the production build against its own server and database, so it never touches dev data. */
export default defineConfig({
  testDir: 'e2e',
  workers: 1, // tests share one project's queue
  timeout: 30_000,
  use: { baseURL: 'http://127.0.0.1:4100', channel: 'chrome', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: {
    command: 'rm -rf .data/e2e && node server/src/main.ts',
    url: 'http://127.0.0.1:4100/healthz',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 8_000 },
    env: {
      PORT: '4100', DEV_DATABASE_PORT: '54331', DEV_DATABASE_DIR: 'e2e',
      DEMO_ENABLED: 'true', MAX_ATTEMPTS: '2', RETRY_BASE_MS: '50', BREAKER_COOLDOWN_MS: '2000',
    },
  },
})
