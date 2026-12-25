import { Ban, Check, Clock, Copy, LoaderCircle, RotateCw, Send, X, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { DeliveryStatus, Endpoint } from './api.ts'

export const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
export const dateTime = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' })

export const Logo = ({ className = 'size-8' }: { className?: string }) => (
  <svg viewBox="0 0 32 32" className={className} aria-hidden>
    <rect width="32" height="32" rx="9" className="fill-brand" />
    <path d="M20 7v11.5a5 5 0 0 1-10 0V15l3.5 3.5" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

const VARIANTS = {
  primary: 'bg-brand text-white border-brand hover:brightness-110',
  plain: 'bg-surface border-line hover:border-muted',
  danger: 'bg-surface border-line text-bad-ink hover:border-bad',
}
export function Button({ variant = 'plain', icon: Icon, className = '', children, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANTS; icon?: LucideIcon }) {
  return (
    <button type="button" {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg border px-3.5 py-2 font-medium whitespace-nowrap transition active:translate-y-px disabled:opacity-50 ${VARIANTS[variant]} ${className}`}>
      {Icon && <Icon className="size-4" aria-hidden />}{children}
    </button>
  )
}

export const Card = ({ children, className = '' }: { children: ReactNode; className?: string }) =>
  <section className={`rounded-xl border border-line bg-surface ${className}`}>{children}</section>

export const PageHeader = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => (
  <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div className="min-w-0">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children && <div className="mt-1 max-w-2xl text-muted">{children}</div>}
    </div>
    {action}
  </header>
)

const TONES = {
  good: 'text-good-ink', bad: 'text-bad-ink', warn: 'text-warn-ink', muted: 'text-muted',
}
export const Badge = ({ tone, icon: Icon, children }: { tone: keyof typeof TONES; icon: LucideIcon; children: ReactNode }) => (
  <span className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${TONES[tone]}`}>
    <Icon className="size-4" strokeWidth={2.25} aria-hidden />{children}
  </span>
)

export function StatusBadge({ status, retrying }: { status: DeliveryStatus; retrying?: boolean }) {
  if (status === 'succeeded') return <Badge tone="good" icon={Check}>Delivered</Badge>
  if (status === 'dead') return <Badge tone="bad" icon={X}>Dead</Badge>
  if (status === 'in_flight') return <Badge tone="muted" icon={Send}>Sending</Badge>
  return retrying ? <Badge tone="warn" icon={RotateCw}>Retrying</Badge> : <Badge tone="muted" icon={Clock}>Queued</Badge>
}

export function HealthBadge({ endpoint }: { endpoint: Endpoint }) {
  if (!endpoint.enabled) return <Badge tone="muted" icon={Ban}>Disabled</Badge>
  if (endpoint.breakerState === 'open') return <Badge tone="bad" icon={X}>Circuit open</Badge>
  if (endpoint.breakerState === 'half_open') return <Badge tone="warn" icon={RotateCw}>Testing recovery</Badge>
  return <Badge tone="good" icon={Check}>Healthy</Badge>
}

export const ErrorNote = ({ error }: { error: Error | null }) =>
  error && <p role="alert" className="my-3 rounded-lg border border-bad px-3 py-2 text-bad-ink">{error.message}</p>

export const Loading = () => (
  <p className="flex items-center justify-center gap-2 p-10 text-muted"><LoaderCircle className="size-4 animate-spin" aria-hidden />Loading</p>
)

/** The three states every list has before it has rows. */
export function ListState({ query, icon: Icon, empty }: {
  query: { isPending: boolean; error: Error | null }; icon: LucideIcon; empty: ReactNode
}) {
  if (query.isPending) return <Loading />
  if (query.error) return <div className="p-3"><ErrorNote error={query.error} /></div>
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center text-muted">
      <Icon className="size-7" strokeWidth={1.5} aria-hidden />
      <div>{empty}</div>
    </div>
  )
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const Icon = copied ? Check : Copy
  return (
    <button type="button" aria-label={copied ? 'Copied' : label} title={copied ? 'Copied' : label}
      onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true), () => {})}
      className="rounded-md p-1.5 text-muted hover:bg-page hover:text-ink"><Icon className="size-4" aria-hidden /></button>
  )
}

/** Native dialog: focus trapping, Escape and the backdrop come from the browser. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-line bg-surface p-6 text-ink shadow-2xl backdrop:bg-rail/60">
      <h2 className="mb-4 text-lg font-semibold tracking-tight">{title}</h2>
      {children}
    </dialog>
  )
}

export const inputClass = 'mt-1.5 w-full rounded-lg border border-line bg-page px-3 py-2 font-normal placeholder:text-muted'
export const Th = ({ children, className = '' }: { children?: ReactNode; className?: string }) =>
  <th className={`px-4 py-3 text-left font-medium whitespace-nowrap text-muted ${className}`}>{children}</th>
