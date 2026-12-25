import { MailCheck, RotateCw } from 'lucide-react'
import { Link } from 'react-router'
import { api, useAction, useDeadLetters } from '../api.ts'
import { Button, Card, ErrorNote, ListState, PageHeader, Th, time } from '../ui.tsx'

export function DeadLetters() {
  const query = useDeadLetters()
  const items = query.data?.pages.flatMap((page) => page.items) ?? []
  const replayOne = useAction((id: string) => api(`/deliveries/${id}/replay`, { method: 'POST' }))
  const replayAll = useAction(() => api('/deliveries/replay', { method: 'POST', body: {} }))
  return (
    <>
      <PageHeader title="Dead letters" action={items.length > 0 &&
        <Button variant="primary" icon={RotateCw} disabled={replayAll.isPending} onClick={() => replayAll.mutate()}>Replay all</Button>}>
        Deliveries that used up every attempt. Fix the receiver, then replay them.
      </PageHeader>
      <ErrorNote error={replayOne.error ?? replayAll.error} />
      <Card className="overflow-x-auto">
        {items.length ? (
          <table className="w-full">
            <thead className="border-b border-line"><tr>
              <Th>Event</Th><Th className="hidden sm:table-cell">Endpoint</Th><Th>Last result</Th>
              <Th className="hidden text-right md:table-cell">Attempts</Th><Th className="hidden md:table-cell">Created</Th><Th><span className="sr-only">Actions</span></Th>
            </tr></thead>
            <tbody className="divide-y divide-line">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-page">
                  <td className="px-4 py-2.5">
                    <Link className="font-medium text-accent hover:underline" to={`/events/${item.eventId}`}>{item.eventType}</Link>
                    <p className="text-xs text-muted sm:hidden">{item.endpointName}</p>
                  </td>
                  <td className="hidden px-4 py-2.5 sm:table-cell">{item.endpointName}</td>
                  <td className="px-4 py-2.5 font-medium text-bad-ink">{item.lastStatusCode ? `HTTP ${item.lastStatusCode}` : item.lastError}</td>
                  <td className="hidden px-4 py-2.5 text-right tabular-nums md:table-cell">{item.attemptCount}</td>
                  <td className="hidden px-4 py-2.5 whitespace-nowrap text-muted tabular-nums md:table-cell">{time(item.createdAt)}</td>
                  <td className="px-4 py-2.5 text-right"><Button disabled={replayOne.isPending} onClick={() => replayOne.mutate(item.id)}>Replay</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <ListState query={query} icon={MailCheck} empty="Nothing here. Every delivery succeeded or is still being retried." />}
      </Card>
      {query.hasNextPage && <Button className="mt-4" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>Load more</Button>}
    </>
  )
}
