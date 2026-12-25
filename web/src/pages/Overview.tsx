import { Webhook } from 'lucide-react'
import { Link } from 'react-router'
import { useEndpoints, useStats } from '../api.ts'
import { StatTiles, Throughput } from '../Throughput.tsx'
import { Card, ErrorNote, HealthBadge, ListState, Loading, PageHeader } from '../ui.tsx'

export function Overview() {
  const stats = useStats()
  const endpoints = useEndpoints()
  return (
    <>
      <PageHeader title="Overview">How deliveries are going right now.</PageHeader>
      <ErrorNote error={stats.error} />
      {stats.isPending && <Loading />}
      {stats.data && (
        <div className="space-y-4">
          <StatTiles stats={stats.data} />
          <Card className="p-4 sm:p-6"><Throughput stats={stats.data} /></Card>
        </div>
      )}
      <Card className="mt-4">
        <h2 className="border-b border-line px-4 py-4 text-base font-semibold sm:px-6">Endpoint health</h2>
        {endpoints.data?.length ? (
          <ul className="divide-y divide-line">
            {endpoints.data.map((endpoint) => (
              <li key={endpoint.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-3.5 sm:px-6">
                <span className="font-medium">{endpoint.name}</span>
                <span className="flex items-center gap-6">
                  {endpoint.pending > 0 && <span className="text-muted tabular-nums">{endpoint.pending.toLocaleString()} waiting</span>}
                  <HealthBadge endpoint={endpoint} />
                </span>
              </li>
            ))}
          </ul>
        ) : <ListState query={endpoints} icon={Webhook} empty={<>No endpoints yet. <Link className="font-medium text-accent underline" to="/lab">Open the Chaos Lab</Link> to create demo receivers.</>} />}
      </Card>
    </>
  )
}
