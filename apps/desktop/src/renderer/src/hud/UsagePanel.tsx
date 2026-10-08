import { useEffect, useState } from 'react'
import type { UsageHistory, UsageUnit } from '../../../shared/types'
import { useStore } from '../store/store'
import { CyberLifeLogo } from './CyberLifeLogo'
import { Decode } from './Decode'

const RANGES: Record<UsageUnit, readonly number[]> = { day: [7, 14, 30], hour: [24, 48, 72] }
const DEFAULT_RANGE: Record<UsageUnit, number> = { day: 14, hour: 24 }
const SUFFIX: Record<UsageUnit, string> = { day: 'D', hour: 'H' }

const money = (v: number): string => `$${v < 10 ? v.toFixed(2) : v.toFixed(1)}`
const kTokens = (v: number): string =>
  v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : String(v)
const shortPath = (p: string): string => {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : p || '—'
}

const HELPER_NAMES = {
  narrator: 'Narrator (reports, remarks)',
  memory: 'Memory consolidation',
  dictation: 'Dictation clean-up',
  git: 'Commit messages',
  study: 'Study (translations, summaries)',
  briefing: 'Daily briefing (news, weather)'
}

const pct = (part: number, whole: number): string =>
  whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—'

export function UsagePanel(): React.JSX.Element | null {
  const open = useStore((s) => s.usageOpen)
  return open ? <UsageDrawer /> : null
}

function UsageDrawer(): React.JSX.Element {
  const [unit, setUnit] = useState<UsageUnit>('day')
  const [days, setDays] = useState(DEFAULT_RANGE.day)
  const [data, setData] = useState<UsageHistory | null>(null)
  const close = (): void => useStore.getState().setUsageOpen(false)

  useEffect(() => {
    let live = true
    void window.api.usageHistory(days, unit).then((h) => live && setData(h))
    return () => {
      live = false
    }
  }, [days, unit])
  const pickUnit = (u: UsageUnit): void => {
    setUnit(u)
    setDays(DEFAULT_RANGE[u])
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const list = data?.days ?? []
  const today = list.at(-1)
  const week = list.slice(unit === 'hour' ? -24 : -7)
  const sum = (arr: typeof list, k: 'costUsd' | 'turns'): number =>
    arr.reduce((n, d) => n + d[k], 0)
  const totalTokens = list.reduce((n, d) => n + d.inputTokens + d.outputTokens + d.cacheTokens, 0)
  const topCost = Math.max(
    ...(data?.projects ?? []).map((p) => p.costUsd),
    ...(data?.helpers ?? []).map((h) => h.costUsd),
    0.0001
  )
  const overhead = list.reduce((n, d) => n + d.helperCostUsd, 0)

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Usage">
        <header className="drawer-head">
          <div>
            <div className="label settings-eyebrow">
              <CyberLifeLogo variant="mark" className="eyebrow-mark" />
              <Decode text="Usage history" />
            </div>
            <h1 className="settings-title">Usage</h1>
          </div>
          <div className="usage-ranges">
            <div className="modes" role="group" aria-label="Granularity">
              {(['day', 'hour'] as const).map((u) => (
                <button key={u} aria-pressed={unit === u} onClick={() => pickUnit(u)}>
                  {u === 'day' ? 'Days' : 'Hours'}
                </button>
              ))}
            </div>
            <div className="modes" role="group" aria-label="Range">
              {RANGES[unit].map((r) => (
                <button key={r} aria-pressed={days === r} onClick={() => setDays(r)}>
                  {r}
                  {SUFFIX[unit]}
                </button>
              ))}
            </div>
          </div>
        </header>
        <div className="drawer-body usage">
          <div className="usage-totals">
            <Stat
              label={unit === 'hour' ? 'This hour' : 'Today'}
              value={money(today?.costUsd ?? 0)}
              detail={`${today?.turns ?? 0} turns`}
            />
            <Stat
              label={unit === 'hour' ? '24 hours' : '7 days'}
              value={money(sum(week, 'costUsd'))}
              detail={`${sum(week, 'turns')} turns`}
            />
            <Stat
              label={unit === 'hour' ? `${days} hours` : `${days} days`}
              value={money(sum(list, 'costUsd'))}
              detail={`${kTokens(totalTokens)} tokens`}
            />
          </div>

          <section className="usage-section">
            <div className="label">Cost per {unit}</div>
            <CostChart days={list} unit={unit} />
          </section>

          {data && data.limits.length > 0 && (
            <section className="usage-section">
              <div className="label">Plan limits</div>
              {data.limits.at(-1)!.ts - data.limits[0].ts >= 2 * 3600_000 ? (
                <LimitChart samples={data.limits} />
              ) : (
                <p className="field-hint">
                  Plan usage is sampled hourly; the trend appears after a few hours.
                </p>
              )}
            </section>
          )}

          <section className="usage-section">
            <div className="label">By project</div>
            {data?.projects.length ? (
              data.projects.map((p) => (
                <div className="usage-project" key={p.cwd} title={p.cwd}>
                  <span className="usage-project-name">{shortPath(p.cwd)}</span>
                  <span className="usage-project-bar">
                    <span style={{ width: `${(p.costUsd / topCost) * 100}%` }} />
                  </span>
                  <span className="usage-project-cost">{money(p.costUsd)}</span>
                  <span className="usage-project-turns">{p.turns}</span>
                </div>
              ))
            ) : (
              <div className="drawer-empty">Nothing recorded in this range.</div>
            )}
          </section>
          <section className="usage-section">
            <div className="label">App overhead (Chloe&apos;s own calls)</div>
            {data?.helpers.length ? (
              data.helpers.map((h) => (
                <div
                  className="usage-project"
                  key={h.kind}
                  title={`in ${kTokens(h.inputTokens)} · out ${kTokens(h.outputTokens)} · cache ${kTokens(h.cacheTokens)}`}
                >
                  <span className="usage-project-name">{HELPER_NAMES[h.kind]}</span>
                  <span className="usage-project-bar">
                    <span style={{ width: `${(h.costUsd / topCost) * 100}%` }} />
                  </span>
                  <span className="usage-project-cost">{money(h.costUsd)}</span>
                  <span className="usage-project-turns">{h.calls}</span>
                </div>
              ))
            ) : (
              <div className="drawer-empty">No narrator, memory or dictation calls yet.</div>
            )}
            {overhead > 0 && (
              <p className="field-hint">
                {money(overhead)} of {money(sum(list, 'costUsd'))} (
                {pct(overhead, sum(list, 'costUsd'))}) in this range. Chat mode is listed under
                projects (its scratch folder).
              </p>
            )}
          </section>
          <p className="field-hint">
            Costs are the API-equivalent amounts Claude Code reports
            {data?.backfilledUntil
              ? `. Before ${new Date(data.backfilledUntil).toLocaleDateString()}, turns are rebuilt from Claude Code's transcripts and their cost is estimated from the token counts at list prices (the app's own narrator and memory calls aren't included there).`
              : ', recorded since this version.'}
          </p>
        </div>
      </aside>
    </div>
  )
}

function Stat(props: { label: string; value: string; detail: string }): React.JSX.Element {
  return (
    <div className="usage-stat">
      <span className="label">{props.label}</span>
      <span className="usage-stat-value">{props.value}</span>
      <span className="usage-stat-detail">{props.detail}</span>
    </div>
  )
}

const W = 500
const H = 130

function CostChart({
  days,
  unit
}: {
  days: UsageHistory['days']
  unit: UsageUnit
}): React.JSX.Element {
  const max = Math.max(...days.map((d) => d.costUsd), 0.01)
  const slot = W / Math.max(1, days.length)
  const every =
    unit === 'hour'
      ? days.length > 48
        ? 6
        : days.length > 24
          ? 3
          : 2
      : days.length > 14
        ? 5
        : days.length > 7
          ? 2
          : 1
  return (
    <svg
      className="usage-chart"
      viewBox={`0 0 ${W} ${H + 18}`}
      role="img"
      aria-label={`Cost per ${unit}`}
    >
      <line x1={0} y1={H + 0.5} x2={W} y2={H + 0.5} className="usage-axis" />
      <text x={W} y={10} textAnchor="end" className="usage-tick">
        {money(max)}
      </text>
      {days.map((d, i) => {
        const h = (d.costUsd / max) * (H - 16)
        return (
          <g key={d.date}>
            <rect
              x={i * slot + slot * 0.2}
              y={H - h}
              width={slot * 0.6}
              height={Math.max(h, d.turns ? 1 : 0)}
              data-today={i === days.length - 1 ? '1' : '0'}
              className="usage-bar"
            >
              <title>
                {`${unit === 'hour' ? `${d.date}:00` : d.date}  ${money(d.costUsd)} · ${d.turns} turns\nin ${kTokens(d.inputTokens)} · out ${kTokens(d.outputTokens)} · cache ${kTokens(d.cacheTokens)}`}
              </title>
            </rect>
            {(days.length - 1 - i) % every === 0 && (
              <text x={i * slot + slot / 2} y={H + 14} textAnchor="middle" className="usage-tick">
                {unit === 'hour'
                  ? new Date(d.ts).getHours() === 0
                    ? d.date.slice(5, 10).replace('-', '/')
                    : `${d.date.slice(11)}h`
                  : d.date.slice(5).replace('-', '/')}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

function LimitChart({ samples }: { samples: UsageHistory['limits'] }): React.JSX.Element {
  const t0 = samples[0].ts
  const span = Math.max(1, samples[samples.length - 1].ts - t0)
  const line = (k: 'fiveHour' | 'week'): string =>
    samples
      .filter((s) => s[k] !== null)
      .map(
        (s) =>
          `${(((s.ts - t0) / span) * W).toFixed(1)},${(H - (s[k] as number) * (H - 8)).toFixed(1)}`
      )
      .join(' ')
  return (
    <svg className="usage-chart" viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label="Plan limits">
      <line x1={0} y1={H + 0.5} x2={W} y2={H + 0.5} className="usage-axis" />
      <line x1={0} y1={8.5} x2={W} y2={8.5} className="usage-grid" />
      <text x={W} y={6} textAnchor="end" className="usage-tick">
        100%
      </text>
      <polyline points={line('week')} className="usage-line" />
      <polyline points={line('fiveHour')} className="usage-line" data-k="5h" />
      <text x={0} y={H + 14} className="usage-tick">
        ── WEEK ‑ ‑ 5H
      </text>
    </svg>
  )
}
