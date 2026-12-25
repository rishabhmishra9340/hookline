import { ArrowLeft, Check, Inbox, RotateCw, X } from 'lucide-react'
import { Link, useParams } from 'react-router'
import { api, useAction, useEvent, useEvents, type EventDetail, type EventSummary } from '../api.ts'
import { Badge, Button, Card, CopyButton, dateTime, ErrorNote, ListState, Loading, PageHeader, StatusBadge, Th, time } from '../ui.tsx'

function Outcome({ event }: { event: EventSummary }) {
  if (event.total === 0) return <span className="text-muted">No subscribers</span>
  if (event.dead > 0) return <Badge tone="bad" icon={X}>{event.dead} of {event.total} dead</Badge>
  if (event.succeeded === event.total) return <Badge tone="good" icon={Check}>{event.total} of {event.total} delivered</Badge>
  return <Badge tone="warn" icon={RotateCw}>{event.succeeded} of {event.total} delivered</Badge>
}

export function Events() {
  const query = useEvents()
  const events = query.data?.pages.flatMap((page) => page.items) ?? []
  return (
    <>
      <PageHeader title="Events">Everything your application has published, newest first.</PageHeader>
      <Card className="overflow-x-auto">
        {events.length ? (
          <table className="w-full">
            <thead className="border-b border-line"><tr>
              <Th>Type</Th><Th className="hidden md:table-cell">Event ID</Th><Th className="hidden sm:table-cell">Received</Th><Th>Deliveries</Th>
            </tr></thead>
            <tbody className="divide-y divide-line">
              {events.map((event) => (
                <tr key={event.id} className="hover:bg-page">
                  <td className="px-4 py-3"><Link className="font-medium text-accent hover:underline" to={`/events/${event.id}`}>{event.type}</Link></td>
                  <td className="hidden px-4 py-3 font-mono text-xs text-muted md:table-cell">{event.id}</td>
                  <td className="hidden px-4 py-3 whitespace-nowrap text-muted tabular-nums sm:table-cell">{time(event.createdAt)}</td>
                  <td className="px-4 py-3"><Outcome event={event} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <ListState query={query} icon={Inbox} empty="No events yet. Send some from the Chaos Lab or the API." />}
      </Card>
      {query.hasNextPage && <Button className="mt-4" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>Load older events</Button>}
    </>
  )
}

export function EventPage() {
  const id = useParams().id!
  const { data: event, error } = useEvent(id)
  const replay = useAction((deliveryId: string) => api(`/deliveries/${deliveryId}/replay`, { method: 'POST' }))
  if (!event) return error ? <ErrorNote error={error} /> : <Loading />
  return (
    <>
      <Link className="mb-4 inline-flex items-center gap-1.5 font-medium text-accent hover:underline" to="/events"><ArrowLeft className="size-4" aria-hidden />Events</Link>
      <PageHeader title={event.type}>
        <p className="flex items-center gap-1 font-mono text-xs"><span className="break-all">{event.id}</span><CopyButton text={event.id} label="Copy event ID" /></p>
        <p>{dateTime(event.createdAt)}</p>
      </PageHeader>
      <ErrorNote error={replay.error} />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-4">
          {event.deliveries.length === 0 && <Card className="p-6 text-muted">No enabled endpoint was subscribed to this event type.</Card>}
          {event.deliveries.map((delivery) => (
            <Delivery key={delivery.id} delivery={delivery} busy={replay.isPending} onReplay={() => replay.mutate(delivery.id)} />
          ))}
        </div>
        <section className="overflow-hidden rounded-xl bg-rail text-white">
          <h2 className="border-b border-white/10 px-5 py-3.5 font-semibold">Payload</h2>
          <pre tabIndex={0} className="overflow-x-auto p-5 font-mono text-xs leading-relaxed">{JSON.stringify(event.payload, null, 2)}</pre>
          {event.idempotencyKey && <p className="px-5 pb-5 text-xs break-all text-rail-ink">Idempotency key: {event.idempotencyKey}</p>}
        </section>
      </div>
    </>
  )
}

function Delivery({ delivery, busy, onReplay }: { delivery: EventDetail['deliveries'][number]; busy: boolean; onReplay: () => void }) {
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <h2 className="text-base font-semibold">{delivery.endpointName}</h2>
          <p className="mt-0.5 font-mono text-xs break-all text-muted">{delivery.url}</p>
        </div>
        <div className="flex items-center gap-3">
          <StatusBadge status={delivery.status} retrying={delivery.attemptCount > 0} />
          {delivery.status === 'dead' && <Button icon={RotateCw} disabled={busy} onClick={onReplay}>Replay</Button>}
        </div>
      </div>
      <ol className="mt-5 ml-1.5 space-y-4 border-l-2 border-line pl-5">
        {delivery.attempts.map((attempt) => (
          <li key={attempt.number} className="relative">
            <span aria-hidden className={`absolute top-1 -left-[1.69rem] size-3 rounded-full ring-4 ring-surface ${attempt.ok ? 'bg-good-ink' : 'bg-bad'}`} />
            <p className="flex flex-wrap items-baseline gap-x-3">
              <span className={`font-semibold ${attempt.ok ? 'text-good-ink' : 'text-bad-ink'}`}>{attempt.statusCode ?? 'No response'}</span>
              <span className="text-muted tabular-nums">Attempt {attempt.number}, {time(attempt.createdAt)}, {attempt.durationMs} ms</span>
            </p>
            {(attempt.error || attempt.responseBody) && <pre className="mt-1 font-mono text-xs break-all whitespace-pre-wrap text-muted">{attempt.error ?? attempt.responseBody}</pre>}
          </li>
        ))}
        {delivery.status === 'pending' && <li className="text-muted">
          {new Date(delivery.nextAttemptAt).getTime() > Date.now() ? `Next attempt at ${time(delivery.nextAttemptAt)}` : 'Ready, waiting for the endpoint to have capacity'}
        </li>}
      </ol>
    </Card>
  )
}
