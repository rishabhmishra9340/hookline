import { keepPreviousData, QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

export type DeliveryStatus = 'pending' | 'in_flight' | 'succeeded' | 'dead'
export interface Endpoint {
  id: string; name: string; url: string; eventTypes: string[]; enabled: boolean; maxInFlight: number
  breakerState: 'closed' | 'open' | 'half_open'; breakerOpenUntil: string | null
  pending: number; inFlight: number; dead: number
}
export interface EventSummary { id: string; type: string; createdAt: string; total: number; succeeded: number; dead: number }
export interface Attempt {
  number: number; ok: boolean; statusCode: number | null; error: string | null
  responseBody: string | null; durationMs: number; createdAt: string
}
export interface EventDetail {
  id: string; type: string; payload: unknown; idempotencyKey: string | null; createdAt: string
  deliveries: {
    id: string; status: DeliveryStatus; attemptCount: number; nextAttemptAt: string
    endpointId: string; endpointName: string; url: string; attempts: Attempt[]
  }[]
}
export interface Delivery {
  id: string; eventId: string; status: DeliveryStatus; attemptCount: number; createdAt: string
  eventType: string; endpointName: string; lastStatusCode: number | null; lastError: string | null
}
export interface Stats {
  bucketSeconds: number; series: { at: string; ok: number; failed: number }[]
  attempts: number; ok: number; p95Ms: number | null; pending: number; inFlight: number; dead: number
}
export type LabMode = 'healthy' | 'flaky' | 'slow' | 'down'
export interface LabReceiver { id: string; name: string; mode: LabMode; accepted: number; duplicates: number }
interface Page<T> { items: T[]; nextCursor: string | null }

const KEY = 'hookline.apiKey'
// Session storage: the key is gone when the tab closes.
export const getApiKey = () => sessionStorage.getItem(KEY)
export const isDemo = () => getApiKey()?.startsWith('hk_demo_') ?? false
export function setApiKey(key: string | null) {
  if (key) sessionStorage.setItem(KEY, key)
  else sessionStorage.removeItem(KEY)
  window.dispatchEvent(new Event('hookline:auth'))
}

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; key?: string } = {}): Promise<T> {
  const response = await fetch(`/v1${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${init.key ?? getApiKey() ?? ''}`,
      ...(init.body !== undefined && { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  if (response.status === 401 && !init.key) setApiKey(null)
  if (!response.ok) {
    const problem = await response.json().catch(() => null)
    throw new ApiError(response.status, problem?.error?.message ?? 'The Hookline server is not responding')
  }
  return response.status === 204 ? (undefined as T) : response.json()
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2 },
  },
})

export const useStats = () => useQuery({ queryKey: ['stats'], queryFn: () => api<Stats>('/stats'), refetchInterval: 10_000 })
export const useEndpoints = () => useQuery({ queryKey: ['endpoints'], queryFn: () => api<Endpoint[]>('/endpoints') })
export const useEvent = (id: string) => useQuery({ queryKey: ['events', id], queryFn: () => api<EventDetail>(`/events/${id}`) })
export const useLab = () => useQuery({ queryKey: ['lab'], queryFn: () => api<LabReceiver[]>('/lab') })

function usePages<T>(key: string[], path: string) {
  return useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => api<Page<T>>(path + (pageParam ? `&cursor=${pageParam}` : '')),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
  })
}
export const useEvents = () => usePages<EventSummary>(['events'], '/events?limit=25')
export const useDeadLetters = () => usePages<Delivery>(['deliveries', 'dead'], '/deliveries?status=dead&limit=25')

/** Every write refreshes everything on screen; the data set is small and this can't miss a dependency. */
export function useAction<Input = void, Output = unknown>(run: (input: Input) => Promise<Output>) {
  const client = useQueryClient()
  return useMutation({ mutationFn: run, onSuccess: () => { void client.invalidateQueries() } })
}
