import { Plus, Webhook } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api, isDemo, useAction, useEndpoints, type Endpoint } from '../api.ts'
import { Button, Card, CopyButton, Dialog, ErrorNote, HealthBadge, inputClass, ListState, PageHeader } from '../ui.tsx'

export function Endpoints() {
  const query = useEndpoints()
  const demo = isDemo()
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<Endpoint | null>(null)
  const toggle = useAction((e: Endpoint) => api(`/endpoints/${e.id}`, { method: 'PATCH', body: { enabled: !e.enabled } }))
  const remove = useAction((id: string) => api(`/endpoints/${id}`, { method: 'DELETE' }))

  return (
    <>
      <PageHeader title="Endpoints" action={!demo && <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>Add endpoint</Button>}>
        Where events are sent. Disabled endpoints are skipped for new events; what is already queued waits.
      </PageHeader>
      <ErrorNote error={toggle.error} />
      <Card>
        {query.data?.length ? (
          <ul className="divide-y divide-line">
            {query.data.map((endpoint) => (
              <li key={endpoint.id} aria-label={endpoint.name} className="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-x-4 gap-y-1"><span className="text-base font-semibold">{endpoint.name}</span><HealthBadge endpoint={endpoint} /></p>
                  <p className="mt-1 font-mono text-xs break-all text-muted">{endpoint.url}</p>
                  <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-muted">
                    {([['Events', endpoint.eventTypes.join(', ') || 'all types'], ['At once', endpoint.maxInFlight], ['Waiting', endpoint.pending], ['Dead', endpoint.dead]] as const).map(([label, value]) =>
                      <div key={label} className="flex gap-1.5"><dt>{label}</dt><dd className="font-medium text-ink tabular-nums">{value}</dd></div>)}
                  </dl>
                </div>
                {!demo && (
                  <div className="flex gap-2">
                    <Button disabled={toggle.isPending} onClick={() => toggle.mutate(endpoint)}>{endpoint.enabled ? 'Disable' : 'Enable'}</Button>
                    <Button variant="danger" onClick={() => setDeleting(endpoint)}>Delete</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : <ListState query={query} icon={Webhook} empty="No endpoints yet." />}
      </Card>
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
      {deleting && (
        <Dialog title={`Delete ${deleting.name}?`} onClose={() => setDeleting(null)}>
          <p className="text-muted">Its delivery history and anything still queued for it will be deleted too. This can't be undone.</p>
          <ErrorNote error={remove.error} />
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}>Delete endpoint</Button>
          </div>
        </Dialog>
      )}
    </>
  )
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const create = useAction((body: object) => api<{ secret: string }>('/endpoints', { method: 'POST', body }))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    create.mutate({
      name: form.get('name'), url: form.get('url'), maxInFlight: Number(form.get('maxInFlight')),
      eventTypes: String(form.get('eventTypes')).split(',').map((s) => s.trim()).filter(Boolean),
    })
  }
  if (create.data) {
    return (
      <Dialog title="Save the signing secret" onClose={onClose}>
        <p className="text-muted">Your receiver uses it to check that requests come from Hookline. It is shown only once.</p>
        <div className="mt-4 flex items-center gap-2 rounded-lg border border-line bg-page p-3">
          <code className="flex-1 font-mono text-xs break-all select-all">{create.data.secret}</code>
          <CopyButton text={create.data.secret} label="Copy secret" />
        </div>
        <div className="mt-5 flex justify-end"><Button variant="primary" onClick={onClose}>I've saved it</Button></div>
      </Dialog>
    )
  }
  return (
    <Dialog title="Add endpoint" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block font-medium">Name<input className={inputClass} name="name" required maxLength={80} autoFocus /></label>
        <label className="block font-medium">URL<input className={inputClass} name="url" type="url" required placeholder="https://example.com/webhooks" /></label>
        <label className="block font-medium">Event types<input className={inputClass} name="eventTypes" placeholder="order.created, invoice.paid" />
          <span className="mt-1 block text-xs font-normal text-muted">Separate with commas. Leave empty for all.</span></label>
        <label className="block font-medium">Requests at once<input className={inputClass} name="maxInFlight" type="number" min={1} max={100} defaultValue={5} required /></label>
        <ErrorNote error={create.error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={create.isPending}>Add endpoint</Button>
        </div>
      </form>
    </Dialog>
  )
}
