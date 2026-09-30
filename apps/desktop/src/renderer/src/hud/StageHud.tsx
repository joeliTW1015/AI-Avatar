import { useEffect, useState } from 'react'
import { avatarStatus, useStore, type AvatarStatus } from '../store/store'

const STATUS_TEXT: Record<AvatarStatus, string> = {
  idle: 'Standby',
  working: 'Processing',
  talking: 'Speaking',
  alert: 'Awaiting approval',
  listening: 'Listening',
  error: 'Error'
}

export function Objective(): React.JSX.Element | null {
  const objective = useStore((s) => s.objective)
  const todos = useStore((s) => s.todos)
  if (!objective) return null
  return (
    <div className="objective" key={objective}>
      <div className="label">Objective</div>
      <div className="objective-text">{objective}</div>
      {todos.length > 0 && (
        <div className="objective-steps" aria-label="任務進度">
          {todos.map((t, i) => (
            <span key={i} data-s={t.status} title={t.content} />
          ))}
        </div>
      )}
    </div>
  )
}

export function Toasts(): React.JSX.Element {
  const toasts = useStore((s) => s.toasts)
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div className="toast" data-tone={t.tone} key={t.id}>
          <div className="toast-bar" />
          <div className="toast-body">
            <div className="label">{t.label}</div>
            {t.detail && <div className="toast-detail">{t.detail}</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

export function Subtitle({ name }: { name: string }): React.JSX.Element | null {
  const speech = useStore((s) => s.speech)
  const speaking = useStore((s) => s.speaking)
  // The id of the line whose linger time has run out.
  const [expired, setExpired] = useState<string | null>(null)

  // Keep the line up briefly after the voice ends so it can be read.
  useEffect(() => {
    if (speaking || !speech) return
    const id = speech.id
    const t = setTimeout(() => setExpired(id), 2500)
    return () => clearTimeout(t)
  }, [speaking, speech])

  const voice = useStore((s) => s.settings?.voice)
  const visible = speaking || (speech !== null && expired !== speech.id)
  if (!speech || !visible || voice?.subtitleLang === 'off') return null
  // Show the translation when there is one; "both" adds the spoken line underneath.
  const main = speech.subtitle ?? speech.speech
  const original = voice?.subtitleMode === 'both' && speech.subtitle ? speech.speech : null
  return (
    <div className="subtitle">
      <div className="label subtitle-name">{name}</div>
      <div className="subtitle-text" key={speech.id}>
        {main}
        {original && <span className="subtitle-original">{original}</span>}
      </div>
    </div>
  )
}

export function StatusReadout(): React.JSX.Element {
  const status = useStore(avatarStatus)
  const tts = useStore((s) => s.tts)
  // Re-evaluate once the error flash window passes.
  const errorFlashUntil = useStore((s) => s.errorFlashUntil)
  const [, tick] = useState(0)
  useEffect(() => {
    const ms = errorFlashUntil - Date.now()
    if (ms <= 0) return
    const t = setTimeout(() => tick((n) => n + 1), ms + 20)
    return () => clearTimeout(t)
  }, [errorFlashUntil])

  return (
    <div className="status">
      <div className="led" data-status={status} />
      <div className="status-text">
        <span className="label">
          {tts && !tts.ok ? 'Voice offline · subtitles only' : 'Status'}
        </span>
        <span className="status-state">{STATUS_TEXT[status]}</span>
      </div>
    </div>
  )
}

function Meter(props: {
  label: string
  pct: number | null
  detail: string
  title?: string
}): React.JSX.Element {
  const pct = props.pct ?? 0
  const cells = Math.round(pct * 16)
  const level = pct > 0.95 ? 'critical' : pct > 0.8 ? 'warn' : 'ok'
  return (
    <div className="meter" data-level={level} title={props.title}>
      <div className="meter-head">
        <span className="label">{props.label}</span>
        <span className="meter-value">{props.pct === null ? '—' : props.detail}</span>
      </div>
      <div
        className="meter-cells"
        role="meter"
        aria-label={props.label}
        aria-valuenow={Math.round(pct * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        {Array.from({ length: 16 }, (_, i) => (
          <span key={i} data-on={i < cells ? '1' : '0'} />
        ))}
      </div>
    </div>
  )
}

function resetText(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const ms = d.getTime() - Date.now()
  if (ms <= 0) return '即將重置'
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const when = d.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  return `${h > 0 ? `${h} 小時 ` : ''}${m} 分鐘後重置（${when}）`
}

/** Context window plus the plan's 5-hour and weekly usage windows. */
export function Meters(): React.JSX.Element {
  const ctx = useStore((s) => s.context)
  const limits = useStore((s) => s.limits)
  const ctxPct = ctx ? ctx.used / ctx.max : null
  return (
    <div className="meters">
      <Meter
        label="Context"
        pct={ctxPct}
        detail={ctx ? `${Math.round((ctxPct ?? 0) * 100)}% · ${(ctx.used / 1000).toFixed(0)}k` : ''}
        title={
          ctx ? `${ctx.used.toLocaleString()} / ${ctx.max.toLocaleString()} tokens` : undefined
        }
      />
      {limits.fiveHour && (
        <Meter
          label="5H limit"
          pct={limits.fiveHour.utilization}
          detail={`${Math.round(limits.fiveHour.utilization * 100)}%`}
          title={resetText(limits.fiveHour.resetsAt)}
        />
      )}
      {limits.week && (
        <Meter
          label="Week limit"
          pct={limits.week.utilization}
          detail={`${Math.round(limits.week.utilization * 100)}%`}
          title={resetText(limits.week.resetsAt)}
        />
      )}
    </div>
  )
}
