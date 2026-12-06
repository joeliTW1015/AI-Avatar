import { useEffect, useState } from 'react'
import type { UsageHistory, UsageSource, UsageUnit } from '../../../shared/types'
import { useStore } from '../store/store'
import { CyberLifeLogo } from './CyberLifeLogo'
import { Decode } from './Decode'

type Metric = 'tokens' | 'cost'

const RANGES: Record<UsageUnit, readonly number[]> = {
  minute: [12, 36],
  hour: [6, 24, 48, 72],
  day: [7, 14, 30]
}
const DEFAULT_RANGE: Record<UsageUnit, number> = { minute: 12, hour: 24, day: 14 }
const rangeLabel = (unit: UsageUnit, r: number): string =>
  unit === 'minute' ? `${Math.round((r * 5) / 60)}H` : `${r}${unit === 'hour' ? 'H' : 'D'}`

const money = (v: number): string => `$${v < 10 ? v.toFixed(2) : v.toFixed(1)}`
const kTokens = (v: number): string =>
  v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : String(v)
const shortPath = (p: string): string => {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : p || '—'
}
const tokOf = (x: { inputTokens: number; outputTokens: number; cacheTokens: number }): number =>
  x.inputTokens + x.outputTokens + x.cacheTokens

const HELPER_NAMES = {
  narrator: 'Narrator (reports, remarks)',
  memory: 'Memory consolidation',
  dictation: 'Dictation clean-up',
  git: 'Commit messages',
  study: 'Study (translations, summaries)',
  briefing: 'Daily briefing (news, weather)'
}

const SOURCE_NAMES: Record<UsageSource, string> = {
  agy: 'Antigravity',
  claude: 'Claude Code',
  gemini: 'Gemini API',
  opencode: 'OpenCode',
  local: 'Local model',
  omp: 'OMP (local)'
}

const SOURCE_SHORT: Record<UsageSource, string> = {
  agy: 'AGY',
  claude: 'CLAUDE',
  gemini: 'GEMINI',
  opencode: 'OPENCODE',
  local: 'LOCAL',
  omp: 'OMP'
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
  const [metric, setMetric] = useState<Metric>('tokens')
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
  const latest = list.at(-1)
  const midSlice = list.slice(unit === 'minute' ? -3 : unit === 'hour' ? -24 : -7)
  const sumCost = (arr: typeof list): number => arr.reduce((n, d) => n + d.costUsd, 0)
  const sumTurns = (arr: typeof list): number => arr.reduce((n, d) => n + d.turns, 0)
  const sumTok = (arr: typeof list): number => arr.reduce((n, d) => n + tokOf(d), 0)
  const totalCost = sumCost(list)
  const totalTokens = sumTok(list)

  const valOf = (x: {
    costUsd: number
    inputTokens: number
    outputTokens: number
    cacheTokens: number
  }): number => (metric === 'cost' ? x.costUsd : tokOf(x))
  const fmt = (x: {
    costUsd: number
    inputTokens: number
    outputTokens: number
    cacheTokens: number
  }): string => (metric === 'cost' ? money(x.costUsd) : kTokens(tokOf(x)))

  const topSource = Math.max(...(data?.sources ?? []).map(valOf), 0.0001)
  const topModel = Math.max(...(data?.models ?? []).map(valOf), 0.0001)
  const topProject = Math.max(...(data?.projects ?? []).map(valOf), 0.0001)
  const topHelper = Math.max(...(data?.helpers ?? []).map(valOf), 0.0001)
  const overhead = list.reduce((n, d) => n + d.helperCostUsd, 0)

  const latestTok = latest ? tokOf(latest) : 0
  const midTok = sumTok(midSlice)
  const stat1Label = unit === 'minute' ? 'Last 5 min' : unit === 'hour' ? 'This hour' : 'Today'
  const stat2Label = unit === 'minute' ? 'Last 15 min' : unit === 'hour' ? '24 hours' : '7 days'
  const stat3Label =
    unit === 'minute'
      ? `Last ${Math.round((days * 5) / 60)} hour${days > 12 ? 's' : ''}`
      : unit === 'hour'
        ? `${days} hours`
        : `${days} days`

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
              {(
                [
                  ['minute', 'Mins'],
                  ['hour', 'Hours'],
                  ['day', 'Days']
                ] as const
              ).map(([u, label]) => (
                <button key={u} aria-pressed={unit === u} onClick={() => pickUnit(u)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="modes" role="group" aria-label="Range">
              {RANGES[unit].map((r) => (
                <button key={r} aria-pressed={days === r} onClick={() => setDays(r)}>
                  {rangeLabel(unit, r)}
                </button>
              ))}
            </div>
          </div>
        </header>
        <div className="drawer-body usage">
          <div className="usage-totals">
            <Stat
              label={stat1Label}
              value={metric === 'cost' ? money(latest?.costUsd ?? 0) : kTokens(latestTok)}
              detail={
                metric === 'cost'
                  ? `${latest?.turns ?? 0} turns · ${kTokens(latestTok)}`
                  : `${latest?.turns ?? 0} turns${(latest?.costUsd ?? 0) > 0 ? ` · ${money(latest!.costUsd)}` : ''}`
              }
            />
            <Stat
              label={stat2Label}
              value={metric === 'cost' ? money(sumCost(midSlice)) : kTokens(midTok)}
              detail={
                metric === 'cost'
                  ? `${sumTurns(midSlice)} turns · ${kTokens(midTok)}`
                  : `${sumTurns(midSlice)} turns${sumCost(midSlice) > 0 ? ` · ${money(sumCost(midSlice))}` : ''}`
              }
            />
            <Stat
              label={stat3Label}
              value={metric === 'cost' ? money(totalCost) : kTokens(totalTokens)}
              detail={
                metric === 'cost'
                  ? `${kTokens(totalTokens)} tokens · ${sumTurns(list)} turns`
                  : `${sumTurns(list)} turns${totalCost > 0 ? ` · ${money(totalCost)}` : ''}`
              }
            />
          </div>

          <section className="usage-section">
            <div className="usage-section-head">
              <div className="label">
                {metric === 'cost' ? 'Cost' : 'Tokens'} per {unit === 'minute' ? '5 min' : unit}
              </div>
              <div className="modes" role="group" aria-label="Metric">
                {(['tokens', 'cost'] as const).map((m) => (
                  <button key={m} aria-pressed={metric === m} onClick={() => setMetric(m)}>
                    {m === 'tokens' ? 'Tokens' : 'Cost'}
                  </button>
                ))}
              </div>
            </div>
            <UsageChart days={list} unit={unit} metric={metric} />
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
            <div className="label">By source</div>
            {data?.sources.length ? (
              data.sources.map((s) => (
                <div
                  className="usage-project"
                  key={s.source}
                  title={`${SOURCE_NAMES[s.source]} · in ${kTokens(s.inputTokens)} · out ${kTokens(s.outputTokens)} · cache ${kTokens(s.cacheTokens)}${s.costUsd > 0 ? ` · ${money(s.costUsd)}` : ''} · ${s.turns} turns / ${s.calls} small calls`}
                >
                  <span className="usage-project-name">{SOURCE_NAMES[s.source]}</span>
                  <span className="usage-project-bar">
                    <span style={{ width: `${Math.min(100, (valOf(s) / topSource) * 100)}%` }} />
                  </span>
                  <span className="usage-project-cost">{fmt(s)}</span>
                  <span className="usage-project-turns">{s.turns + s.calls}</span>
                </div>
              ))
            ) : (
              <div className="drawer-empty">Nothing recorded in this range.</div>
            )}
          </section>

          <section className="usage-section">
            <div className="label">By model</div>
            {data?.models.length ? (
              data.models.map((m) => (
                <div
                  className="usage-project"
                  key={`${m.source}:${m.model}`}
                  title={`${m.model} (${SOURCE_NAMES[m.source]})\nin ${kTokens(m.inputTokens)} · out ${kTokens(m.outputTokens)} · cache ${kTokens(m.cacheTokens)}${m.costUsd > 0 ? ` · ${money(m.costUsd)}` : ''} · ${m.turns} turns / ${m.calls} calls`}
                >
                  <span className="usage-project-name">
                    {m.model}
                    <span className="usage-model-src">{SOURCE_SHORT[m.source]}</span>
                  </span>
                  <span className="usage-project-bar">
                    <span style={{ width: `${Math.min(100, (valOf(m) / topModel) * 100)}%` }} />
                  </span>
                  <span className="usage-project-cost">{fmt(m)}</span>
                  <span className="usage-project-turns">{m.turns + m.calls}</span>
                </div>
              ))
            ) : (
              <div className="drawer-empty">Nothing recorded in this range.</div>
            )}
          </section>

          <section className="usage-section">
            <div className="label">By project</div>
            {data?.projects.length ? (
              data.projects.map((p) => (
                <div
                  className="usage-project"
                  key={p.cwd}
                  title={`${p.cwd}\nin ${kTokens(p.inputTokens)} · out ${kTokens(p.outputTokens)} · cache ${kTokens(p.cacheTokens)}${p.costUsd > 0 ? ` · ${money(p.costUsd)}` : ''}`}
                >
                  <span className="usage-project-name">{shortPath(p.cwd)}</span>
                  <span className="usage-project-bar">
                    <span style={{ width: `${Math.min(100, (valOf(p) / topProject) * 100)}%` }} />
                  </span>
                  <span className="usage-project-cost">{fmt(p)}</span>
                  <span className="usage-project-turns">{p.turns}</span>
                </div>
              ))
            ) : (
              <div className="drawer-empty">Nothing recorded in this range.</div>
            )}
          </section>

          <section className="usage-section">
            <div className="label">App overhead (small-model calls)</div>
            {data?.helpers.length ? (
              data.helpers.map((h) => (
                <div
                  className="usage-project"
                  key={h.kind}
                  title={`in ${kTokens(h.inputTokens)} · out ${kTokens(h.outputTokens)} · cache ${kTokens(h.cacheTokens)}${h.costUsd > 0 ? ` · ${money(h.costUsd)}` : ''}`}
                >
                  <span className="usage-project-name">{HELPER_NAMES[h.kind]}</span>
                  <span className="usage-project-bar">
                    <span style={{ width: `${Math.min(100, (valOf(h) / topHelper) * 100)}%` }} />
                  </span>
                  <span className="usage-project-cost">{fmt(h)}</span>
                  <span className="usage-project-turns">{h.calls}</span>
                </div>
              ))
            ) : (
              <div className="drawer-empty">No narrator, memory or dictation calls yet.</div>
            )}
            {overhead > 0 && (
              <p className="field-hint">
                {money(overhead)} of {money(totalCost)} ({pct(overhead, totalCost)}) in this range.
              </p>
            )}
          </section>

          <p className="field-hint">
            Tokens are recorded across Antigravity, Claude Code, Gemini, OpenCode, OMP and local
            models. USD costs are the API-equivalent amounts Claude Code reports
            {data?.backfilledUntil
              ? `; turns before ${new Date(data.backfilledUntil).toLocaleDateString()} were rebuilt from Claude Code transcripts.`
              : '.'}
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

function UsageChart({
  days,
  unit,
  metric
}: {
  days: UsageHistory['days']
  unit: UsageUnit
  metric: Metric
}): React.JSX.Element {
  const val = (d: UsageHistory['days'][number]): number =>
    metric === 'cost' ? d.costUsd : tokOf(d)
  const max = Math.max(...days.map(val), metric === 'cost' ? 0.01 : 1)
  const slot = W / Math.max(1, days.length)
  const every =
    unit === 'minute'
      ? days.length > 18
        ? 6
        : 3
      : unit === 'hour'
        ? days.length > 48
          ? 6
          : days.length > 24
            ? 3
            : days.length > 12
              ? 2
              : 1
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
      aria-label={`${metric === 'cost' ? 'Cost' : 'Tokens'} per ${unit}`}
    >
      <line x1={0} y1={H + 0.5} x2={W} y2={H + 0.5} className="usage-axis" />
      <text x={W} y={10} textAnchor="end" className="usage-tick">
        {metric === 'cost' ? money(max) : kTokens(max)}
      </text>
      {days.map((d, i) => {
        const v = val(d)
        const h = (v / max) * (H - 16)
        const active = v > 0 || d.turns > 0
        const when =
          unit === 'minute' ? d.date.slice(11) : unit === 'hour' ? `${d.date}:00` : d.date
        return (
          <g key={d.date}>
            <rect
              x={i * slot + slot * 0.2}
              y={H - h}
              width={slot * 0.6}
              height={Math.max(h, active ? 1 : 0)}
              data-today={i === days.length - 1 ? '1' : '0'}
              className="usage-bar"
            >
              <title>
                {`${when}  ${kTokens(tokOf(d))} tokens${d.costUsd > 0 ? ` · ${money(d.costUsd)}` : ''} · ${d.turns} turns\nin ${kTokens(d.inputTokens)} · out ${kTokens(d.outputTokens)} · cache ${kTokens(d.cacheTokens)}`}
              </title>
            </rect>
            {(days.length - 1 - i) % every === 0 && (
              <text x={i * slot + slot / 2} y={H + 14} textAnchor="middle" className="usage-tick">
                {unit === 'minute'
                  ? d.date.slice(11)
                  : unit === 'hour'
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
