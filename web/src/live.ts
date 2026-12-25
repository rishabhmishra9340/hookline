import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { getApiKey, setApiKey } from './api.ts'

/**
 * Listens for "something changed" and refetches what is on screen.
 * EventSource cannot send an Authorization header, and a key in the URL would
 * end up in access logs, so the stream is read with fetch instead.
 */
export function useLiveUpdates(): boolean {
  const client = useQueryClient()
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    const abort = new AbortController()
    async function run() {
      for (let failures = 0; !abort.signal.aborted; failures++) {
        try {
          const response = await fetch('/v1/stream', { headers: { authorization: `Bearer ${getApiKey()}` }, signal: abort.signal })
          if (response.status === 401) return setApiKey(null) // expired; retrying forever would keep the server busy
          if (!response.ok || !response.body) throw new Error(`Stream failed: ${response.status}`)
          setConnected(true)
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            failures = 0
            // cancelRefetch: false lets a running request finish, so steady traffic can't starve the UI.
            if (value.includes('data:')) void client.invalidateQueries({}, { cancelRefetch: false })
          }
        } catch { /* reconnect below */ }
        if (abort.signal.aborted) return
        setConnected(false)
        await new Promise((resolve) => setTimeout(resolve, Math.min(10_000, 500 * 2 ** failures)))
      }
    }
    void run()
    return () => abort.abort()
  }, [client])

  return connected
}
