import { Activity, FlaskConical, Inbox, LogOut, MailX, Moon, Sun, Webhook } from 'lucide-react'
import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import { NavLink, Outlet, Route, Routes, useNavigate } from 'react-router'
import { api, getApiKey, isDemo, queryClient, setApiKey, useStats } from './api.ts'
import { useLiveUpdates } from './live.ts'
import { DeadLetters } from './pages/DeadLetters.tsx'
import { Endpoints } from './pages/Endpoints.tsx'
import { EventPage, Events } from './pages/Events.tsx'
import { Lab } from './pages/Lab.tsx'
import { Overview } from './pages/Overview.tsx'
import { useTheme } from './theme.ts'
import { Button, Card, inputClass, Logo } from './ui.tsx'

const NAV = [
  { to: '/', label: 'Overview', icon: Activity },
  { to: '/events', label: 'Events', icon: Inbox },
  { to: '/endpoints', label: 'Endpoints', icon: Webhook },
  { to: '/dead-letters', label: 'Dead letters', icon: MailX },
  { to: '/lab', label: 'Chaos Lab', icon: FlaskConical },
]

function subscribe(onChange: () => void) {
  window.addEventListener('hookline:auth', onChange)
  return () => window.removeEventListener('hookline:auth', onChange)
}

export function App() {
  const apiKey = useSyncExternalStore(subscribe, getApiKey)
  if (!apiKey) return <SignIn />
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Overview />} />
        <Route path="events" element={<Events />} />
        <Route path="events/:id" element={<EventPage />} />
        <Route path="endpoints" element={<Endpoints />} />
        <Route path="dead-letters" element={<DeadLetters />} />
        <Route path="lab" element={<Lab />} />
        <Route path="*" element={<p className="text-muted">Page not found.</p>} />
      </Route>
    </Routes>
  )
}

/** A side rail on wide screens; a top bar plus bottom tabs on phones. */
function Layout() {
  const live = useLiveUpdates()
  const dead = useStats().data?.dead ?? 0
  const { theme, toggle } = useTheme()
  const railButton = 'flex items-center gap-3 rounded-lg p-2 hover:bg-white/10 hover:text-white lg:w-full lg:px-3'
  return (
    <div className="lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
      <header className="flex items-center justify-between bg-rail px-4 py-3 text-rail-ink lg:sticky lg:top-0 lg:h-dvh lg:flex-col lg:items-stretch lg:px-3 lg:py-5">
        <div className="flex items-center gap-3 text-lg font-semibold tracking-tight text-white lg:px-2"><Logo />Hookline</div>
        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-white/10 bg-rail px-1 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] lg:static lg:mt-8 lg:flex lg:flex-1 lg:flex-col lg:gap-1 lg:border-0 lg:p-0">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) =>
              `relative flex flex-col items-center gap-1 rounded-lg py-1.5 text-[0.6875rem] font-medium transition lg:flex-row lg:gap-3 lg:px-3 lg:py-2.5 lg:text-sm ${isActive ? 'bg-white/12 text-white' : 'hover:text-white'}`}>
              <Icon className="size-5 lg:size-4.5" strokeWidth={1.75} aria-hidden />{label}
              {to === '/dead-letters' && dead > 0 && (
                <span className="absolute top-0 left-1/2 ml-1.5 rounded-full bg-[#c22f30] px-1.5 text-[0.6875rem] leading-4.5 font-semibold text-white tabular-nums lg:static lg:ml-auto">{dead > 99 ? '99+' : dead}</span>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="flex items-center gap-1 lg:flex-col lg:items-stretch">
          <p role="status" className="flex items-center gap-3 p-2 text-white lg:px-3">
            <span aria-hidden className="grid size-4.5 place-items-center"><span className={`size-2.5 rounded-full ${live ? 'bg-[#3ddc5b]' : 'animate-pulse bg-[#fbb315]'}`} /></span>
            {live ? 'Live' : 'Reconnecting'}
          </p>
          <button type="button" className={railButton} onClick={toggle} aria-label={`Use ${theme === 'dark' ? 'light' : 'dark'} theme`}>
            {theme === 'dark' ? <Sun className="size-4.5" aria-hidden /> : <Moon className="size-4.5" aria-hidden />}
            <span className="hidden lg:inline">{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
          </button>
          <button type="button" className={railButton} aria-label="Sign out" onClick={() => { setApiKey(null); queryClient.clear() }}>
            <LogOut className="size-4.5" aria-hidden /><span className="hidden lg:inline">Sign out</span>
          </button>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl px-4 pt-6 pb-28 lg:px-10 lg:py-10">
        {isDemo() && <p className="mb-6 rounded-lg border border-line bg-surface px-4 py-3 text-muted">This demo is private to you and is deleted an hour after it starts. Adding your own endpoints is turned off.</p>}
        <Outlet />
      </main>
    </div>
  )
}

function SignIn() {
  const [error, setError] = useState<string | null>(null)
  const [demo, setDemo] = useState<'checking' | 'off' | 'on' | 'starting'>('checking')
  const navigate = useNavigate()
  useEffect(() => {
    api<{ enabled: boolean }>('/demo').then(({ enabled }) => setDemo(enabled ? 'on' : 'off'), () => setDemo('off'))
  }, [])
  async function startDemo() {
    setDemo('starting')
    setError(null)
    try {
      const { apiKey } = await api<{ apiKey: string }>('/demo', { method: 'POST' })
      await navigate('/lab')
      setApiKey(apiKey)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not start the demo')
      setDemo('on')
    }
  }
  const hasDemo = demo === 'on' || demo === 'starting'
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const key = String(new FormData(event.currentTarget).get('key')).trim()
    try {
      await api('/stats', { key })
      setApiKey(key)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not sign in')
    }
  }
  return (
    <main className="grid min-h-dvh place-items-center bg-rail p-4">
      <Card className="w-full max-w-sm p-8">
        <Logo className="size-11" />
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">Hookline</h1>
        <p className="mt-1 mb-6 text-muted">Webhooks that arrive, even when the other side is down.</p>
        {hasDemo && (
          <div className="mb-6 border-b border-line pb-6">
            <Button variant="primary" className="w-full" disabled={demo === 'starting'} onClick={() => void startDemo()}>{demo === 'starting' ? 'Starting' : 'Try the demo'}</Button>
            <p className="mt-2 text-muted">No account needed. You get a private copy for an hour.</p>
          </div>
        )}
        {error && <p role="alert" className="mb-4 text-bad-ink">{error}</p>}
        {demo !== 'checking' && <form onSubmit={submit}>
          <label className="block font-medium">API key
            <input className={inputClass} name="key" type="password" required autoFocus={!hasDemo} autoComplete="off"
              defaultValue={import.meta.env.DEV ? 'hk_dev_local_only' : ''} />
          </label>
          <Button type="submit" variant={hasDemo ? 'plain' : 'primary'} className="mt-4 w-full">Sign in</Button>
        </form>}
      </Card>
    </main>
  )
}
