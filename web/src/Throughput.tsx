import { useState } from 'react'
import type { Stats } from './api.ts'
import { time } from './ui.tsx'

const HEIGHT = 190

/** Rounds up to 2, 4 or 10 times a power of ten, so the midpoint label is a whole number. */
function niceMax(value: number) {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, 1)))
  return [2, 4, 10].map((m) => m * power).find((n) => n >= Math.max(value, 4)) ?? 10 * power
}

export function Throughput({ stats }: { stats: Stats }) {
  const [hovered, setHovered] = useState<number | null>(null)
  const { series, bucketSeconds } = stats
  const max = niceMax(Math.max(...series.map((b) => b.ok + b.failed)))
  const active = hovered === null ? undefined : series[hovered]

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Delivery attempts <span className="text-sm font-normal text-muted">per {bucketSeconds} s, last 15 minutes</span></h2>
        <ul className="flex gap-4 text-xs text-muted">
          <li className="flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-ok" />Succeeded</li>
          <li className="flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-bad" />Failed</li>
        </ul>
      </div>

      <div className="flex gap-2">
        <div className="flex w-9 flex-col justify-between text-right text-xs leading-none text-muted tabular-nums" style={{ height: HEIGHT }} aria-hidden>
          <span>{max.toLocaleString()}</span><span>{(max / 2).toLocaleString()}</span><span>0</span>
        </div>
        <div className="relative flex-1" onMouseLeave={() => setHovered(null)}>
          <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-line" />
          <div className="pointer-events-none absolute inset-x-0 border-t border-line" style={{ top: HEIGHT / 2 }} />
          <div className="relative flex border-b border-muted/50" style={{ height: HEIGHT }} aria-hidden>
            {series.map((bucket, index) => (
              // The hover target is the full column, not just the bar.
              <div key={bucket.at} onMouseEnter={() => setHovered(index)}
                className={`flex h-full flex-1 flex-col items-center justify-end gap-0.5 ${hovered === index ? 'bg-muted/15' : ''}`}>
                {bucket.failed > 0 && <div className="w-[70%] max-w-4 rounded-t-[3px] bg-bad" style={{ height: `${(bucket.failed / max) * 100}%`, minHeight: 2 }} />}
                {bucket.ok > 0 && <div className={`w-[70%] max-w-4 bg-ok ${bucket.failed ? '' : 'rounded-t-[3px]'}`} style={{ height: `${(bucket.ok / max) * 100}%`, minHeight: 2 }} />}
              </div>
            ))}
          </div>
          <div className="mt-1.5 flex justify-between text-xs text-muted tabular-nums" aria-hidden>
            <span>{series[0] && time(series[0].at)}</span><span>now</span>
          </div>
          {active && hovered !== null && (
            <div className="pointer-events-none absolute top-1 z-10 rounded-lg border border-line bg-surface px-3 py-2 text-xs whitespace-nowrap shadow-lg"
              style={hovered < series.length / 2 ? { left: `${((hovered + 1) / series.length) * 100}%` } : { right: `${(1 - hovered / series.length) * 100}%` }}>
              <p className="mb-1 text-muted">{time(active.at)}</p>
              <p><b className="tabular-nums">{active.ok}</b> succeeded</p>
              <p><b className="tabular-nums">{active.failed}</b> failed</p>
            </div>
          )}
        </div>
      </div>

      <details className="mt-3 text-xs text-muted">
        <summary className="cursor-pointer">View as table</summary>
        <div className="mt-2 max-h-48 overflow-auto">
          <table className="w-full max-w-sm text-left tabular-nums">
            <thead><tr><th>Time</th><th>Succeeded</th><th>Failed</th></tr></thead>
            <tbody>{series.filter((b) => b.ok + b.failed > 0).reverse().map((b) =>
              <tr key={b.at}><td>{time(b.at)}</td><td>{b.ok}</td><td>{b.failed}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

export function StatTiles({ stats }: { stats: Stats }) {
  const tiles: [label: string, value: string, unit: string, hint: string][] = [
    ['Attempt success', stats.attempts ? ((stats.ok / stats.attempts) * 100).toFixed(1) : '–', stats.attempts ? '%' : '', `${stats.attempts.toLocaleString()} attempts in 15 min`],
    ['p95 response', stats.p95Ms?.toLocaleString() ?? '–', stats.p95Ms === null ? '' : 'ms', 'how long receivers take'],
    ['Waiting', stats.pending.toLocaleString(), '', `${stats.inFlight} being sent now`],
    ['Dead letters', stats.dead.toLocaleString(), '', 'gave up, can be replayed'],
  ]
  return (
    // One panel: the 1px gaps let the line colour show through as dividers.
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line lg:grid-cols-4">
      {tiles.map(([label, value, unit, hint]) => (
        <div key={label} className="bg-surface p-4 sm:p-5">
          <dt className="font-medium text-muted">{label}</dt>
          <dd className="mt-2 text-3xl font-semibold tracking-tight">{value}{unit && <span className="ml-1 text-base font-medium text-muted">{unit}</span>}</dd>
          <dd className="mt-1 text-xs text-muted">{hint}</dd>
        </div>
      ))}
    </dl>
  )
}
