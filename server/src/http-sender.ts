import http from 'node:http'
import https from 'node:https'
import { parseRetryAfter } from './retry.ts'
import { assertTargetUrl, guardedLookup, isAllowlisted } from './ssrf.ts'

const MAX_RESPONSE_BYTES = 2_048

export interface SendResult {
  ok: boolean
  statusCode: number | null
  error: string | null
  responseBody: string | null
  retryAfterMs: number | null
  durationMs: number
}

export interface SendOptions { timeoutMs: number; allowlist: ReadonlySet<string> }

/**
 * Never rejects: a failed request is an ordinary outcome that gets recorded.
 * node:http is used over fetch because it accepts a custom resolver and never
 * follows redirects (a redirect could lead to an internal address).
 */
export function send(target: string, headers: Record<string, string>, body: string, options: SendOptions): Promise<SendResult> {
  const started = performance.now()
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: Partial<SendResult>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        ok: false, statusCode: null, error: null, responseBody: null, retryAfterMs: null, ...result,
        durationMs: Math.round(performance.now() - started),
      })
    }

    let request: http.ClientRequest | undefined
    // Total deadline, not a socket-idle timeout: a receiver that drips one byte
    // per second must not hold a worker slot forever.
    const timer = setTimeout(() => {
      finish({ error: `Timed out after ${options.timeoutMs}ms` })
      request?.destroy()
    }, options.timeoutMs)

    try {
      const url = new URL(target)
      assertTargetUrl(url, options.allowlist)
      const client = url.protocol === 'https:' ? https : http
      request = client.request(url, {
        method: 'POST',
        lookup: isAllowlisted(url, options.allowlist) ? undefined : guardedLookup,
        headers: {
          ...headers,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'user-agent': 'Hookline/1.0',
        },
      })
      request.on('error', (error: NodeJS.ErrnoException) => finish({ error: error.message || error.code || error.name }))
      request.on('response', (response) => {
        const statusCode = response.statusCode ?? 0
        const chunks: Buffer[] = []
        let size = 0
        const done = () => finish({
          ok: statusCode >= 200 && statusCode < 300,
          statusCode,
          // Postgres text cannot hold NUL bytes.
          responseBody: Buffer.concat(chunks).subarray(0, MAX_RESPONSE_BYTES).toString('utf8').replaceAll('\0', ''),
          retryAfterMs: parseRetryAfter(response.headers['retry-after']),
        })
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
          size += chunk.length
          if (size >= MAX_RESPONSE_BYTES) {
            done()
            response.destroy()
          }
        })
        response.on('end', done)
        response.on('error', (error) => finish({ statusCode, error: error.message }))
      })
      request.end(body)
    } catch (error) {
      finish({ error: error instanceof Error ? error.message : String(error) })
    }
  })
}
