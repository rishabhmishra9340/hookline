import { Unplug, Zap } from 'lucide-react'
import { api, ApiError, useAction, useEndpoints, useLab, useStats, type Endpoint, type LabMode, type LabReceiver } from '../api.ts'
import { StatTiles, Throughput } from '../Throughput.tsx'
import { Button, Card, ErrorNote, HealthBadge, ListState, Logo, PageHeader } from '../ui.tsx'

const MODES: Record<LabMode, string> = {
  healthy: 'Answers in under 100 ms',
  flaky: 'Fails about half of requests',
  slow: 'Takes 2 seconds to answer',
  down: 'Rejects every request',
}

export function Lab() {
  const lab = useLab()
  const endpoints = useEndpoints()
  const stats = useStats()
  const setup = useAction(() => api('/lab/setup', { method: 'POST' }))
  const setMode = useAction(({ id, mode }: { id: string; mode: LabMode }) => api(`/lab/${id}`, { method: 'PUT', body: { mode } }))
  const burst = useAction((count: number) => api('/lab/burst', { method: 'POST', body: { count } }))

  if (lab.error instanceof ApiError && lab.error.status === 404) {
    return <><PageHeader title="Chaos Lab" /><p className="text-muted">The lab is turned off on this server. Set LAB_ENABLED=true to use it.</p></>
  }
  const rows = (lab.data ?? []).map((receiver) => ({ receiver, endpoint: endpoints.data?.find((e) => e.id === receiver.id) }))
  return (
    <>
      <PageHeader title="Chaos Lab">Break a receiver, send traffic, and watch retries, circuit breaking and recovery happen.</PageHeader>
      <ErrorNote error={setup.error ?? setMode.error ?? burst.error} />
      {rows.length === 0 ? (
        <Card><ListState query={lab} icon={Unplug} empty={<>
          <p className="mb-5">Create three demo receivers that you can break on purpose.</p>
          <Button variant="primary" disabled={setup.isPending} onClick={() => setup.mutate()}>Create receivers</Button>
        </>} /></Card>
      ) : (
        <div className="grid items-stretch gap-4 lg:grid-cols-[13rem_minmax(5rem,1fr)_minmax(0,2.4fr)] lg:gap-0">
          <div className="flex flex-col justify-center">
            <div className="rounded-2xl bg-rail p-5 text-white">
              <Logo className="size-10" />
              <p className="mt-4 text-4xl font-semibold tracking-tight tabular-nums">{((stats.data?.pending ?? 0) + (stats.data?.inFlight ?? 0)).toLocaleString()}</p>
              <p className="text-rail-ink">deliveries in the queue</p>
              <div className="mt-5 grid grid-cols-3 gap-2 lg:grid-cols-1">
                {[250, 50, 1].map((count) => (
                  <button key={count} type="button" disabled={burst.isPending} onClick={() => burst.mutate(count)}
                    className={`inline-flex items-center justify-center gap-2 rounded-lg px-2 py-2 font-medium whitespace-nowrap transition active:translate-y-px disabled:opacity-60 ${count === 250 ? 'bg-brand hover:brightness-110' : 'bg-white/10 hover:bg-white/20'}`}>
                    <Zap className="hidden size-4 sm:block" aria-hidden /><span>Send {count}<span className="sr-only lg:not-sr-only"> {count === 1 ? 'event' : 'events'}</span></span>
                  </button>
                ))}
              </div>
            </div>
          </div>
          <Wires endpoints={rows.map((row) => row.endpoint)} />
          <div className="grid auto-rows-fr">
            {rows.map(({ receiver, endpoint }) => (
              <div key={receiver.id} className="py-2">
                <Receiver receiver={receiver} endpoint={endpoint} onMode={(mode) => setMode.mutate({ id: receiver.id, mode })} />
              </div>
            ))}
          </div>
        </div>
      )}
      {stats.data && rows.length > 0 && (
        <div className="mt-6 space-y-4"><StatTiles stats={stats.data} /><Card className="p-4 sm:p-6"><Throughput stats={stats.data} /></Card></div>
      )}
    </>
  )
}

/** One line per receiver, coloured by the real circuit state and moving only while there is work. */
function Wires({ endpoints }: { endpoints: (Endpoint | undefined)[] }) {
  const targetY = (index: number) => ((index + 0.5) / endpoints.length) * 100
  return (
    <div className="relative hidden lg:block" aria-hidden>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        {endpoints.map((endpoint, index) => {
          const broken = !endpoint?.enabled || endpoint.breakerState === 'open'
          const busy = !broken && endpoint.pending + endpoint.inFlight > 0
          const path = `M0 50 C50 50 50 ${targetY(index)} 100 ${targetY(index)}`
          const colour = endpoint?.breakerState === 'open' ? 'stroke-bad' : endpoint?.breakerState === 'half_open' ? 'stroke-warn-ink' : 'stroke-ok'
          return (
            <g key={endpoint?.id ?? index} fill="none" strokeLinecap="round">
              <path d={path} vectorEffect="non-scaling-stroke" strokeWidth={busy ? 6 : 2} className={busy ? `${colour} opacity-20` : broken && endpoint ? colour : 'stroke-muted opacity-50'} strokeDasharray={broken ? '2 7' : undefined} />
              {busy && <path d={path} vectorEffect="non-scaling-stroke" strokeWidth={3} className={`flow ${colour}`} />}
            </g>
          )
        })}
      </svg>
      {endpoints.map((endpoint, index) => endpoint?.breakerState === 'open' && (
        <span key={endpoint.id} style={{ top: `${(50 + targetY(index)) / 2}%` }}
          className="absolute left-1/2 grid size-8 -translate-1/2 place-items-center rounded-full border-2 border-bad bg-surface text-bad-ink">
          <Unplug className="size-4" />
        </span>
      ))}
    </div>
  )
}

function Receiver({ receiver, endpoint, onMode }: { receiver: LabReceiver; endpoint?: Endpoint; onMode: (mode: LabMode) => void }) {
  const counts = [
    ['accepted', receiver.accepted], ['waiting', endpoint ? endpoint.pending + endpoint.inFlight : 0], ['dead', endpoint?.dead ?? 0],
  ] as const
  return (
    <section aria-label={receiver.name} className="flex h-full flex-wrap items-center justify-between gap-x-8 gap-y-4 rounded-xl border border-line bg-surface p-4 sm:p-5">
      <div className="min-w-64 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{receiver.name}</h2>
          {endpoint && <HealthBadge endpoint={endpoint} />}
        </div>
        <div role="group" aria-label={`${receiver.name} behaviour`} className="mt-3 grid grid-cols-4 rounded-lg bg-page p-1">
          {(Object.keys(MODES) as LabMode[]).map((mode) => (
            <button key={mode} type="button" aria-pressed={receiver.mode === mode} onClick={() => onMode(mode)}
              className={`rounded-md px-1 py-1.5 font-medium capitalize transition ${receiver.mode === mode ? 'bg-ink text-page' : 'text-muted hover:text-ink'}`}>{mode}</button>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted">{MODES[receiver.mode]}</p>
      </div>
      <dl className="grid flex-1 basis-48 grid-cols-3 gap-4">
        {counts.map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className={`text-2xl font-semibold tracking-tight tabular-nums ${label === 'dead' && value > 0 ? 'text-bad-ink' : ''}`}>{value.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
