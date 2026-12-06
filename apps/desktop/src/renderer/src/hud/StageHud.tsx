import { useEffect, useState } from 'react'
import type { ServiceState } from '../../../shared/types'
import { avatarStatus, useStore, type AvatarStatus } from '../store/store'
import { RollingNumber } from './RollingNumber'
import { play } from './sfx'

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
        <div className="objective-steps" aria-label="Task progress">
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
            {t.action && (
              <button className="btn btn-quiet toast-action" onClick={t.action.run}>
                {t.action.label}
              </button>
            )}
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

const SERVICE_TEXT: Record<ServiceState['status'], string> = {
  stopped: 'stopped',
  starting: 'starting',
  ready: 'running',
  error: 'error',
  external: 'running (external)',
  unmanaged: 'not managed'
}

/** One small light per local service (TTS, STT); click opens Settings. */
function ServiceLights(): React.JSX.Element | null {
  const services = useStore((s) => s.services)
  if (!services.length) return null
  return (
    <span className="svc-lights">
      {services.map((sv) => (
        <span
          key={sv.name}
          data-status={sv.status}
          title={`${sv.name.toUpperCase()} · ${SERVICE_TEXT[sv.status]}${sv.detail ? ` · ${sv.detail}` : ''}`}
        >
          <i />
          {sv.name.toUpperCase()}
        </span>
      ))}
    </span>
  )
}

const TALK_TEXT = {
  off: '',
  listening: 'Listening',
  capturing: 'Hearing you',
  transcribing: 'Thinking'
}

export function StatusReadout(): React.JSX.Element {
  const status = useStore(avatarStatus)
  const tts = useStore((s) => s.tts)
  const talk = useStore((s) => s.talk)
  // Re-evaluate once the error flash window passes.
  const errorFlashUntil = useStore((s) => s.errorFlashUntil)
  const [, tick] = useState(0)
  useEffect(() => {
    const ms = errorFlashUntil - Date.now()
    if (ms <= 0) return
    const t = setTimeout(() => tick((n) => n + 1), ms + 20)
    return () => clearTimeout(t)
  }, [errorFlashUntil])

  // One click switches both voice services (e.g. to free the VRAM for an experiment).
  const services = useStore((s) => s.services)
  const voiceOff = useStore((s) => s.settings?.services.voiceOff ?? false)
  const [switching, setSwitching] = useState<'on' | 'off' | null>(null)
  const toggleVoice = async (): Promise<void> => {
    if (switching) return
    const on = voiceOff
    const toast = useStore.getState().pushToast
    setSwitching(on ? 'on' : 'off')
    play('toggle')
    try {
      await window.api.setVoiceServices(on)
      const left = useStore
        .getState()
        .services.filter((sv) =>
          on ? sv.status !== 'ready' && sv.status !== 'external' : sv.status === 'external'
        )
      play(on && left.length ? 'warn' : on ? 'complete' : 'stop')
      toast(
        on
          ? {
              label: 'VOICE SERVICES ONLINE',
              detail: left.length
                ? `Not ready: ${left.map((sv) => sv.name.toUpperCase()).join(', ')}`
                : 'TTS and STT are running',
              tone: left.length ? 'warn' : 'ok'
            }
          : {
              label: 'VOICE SERVICES OFFLINE',
              detail: left.length
                ? `Stopped what this app runs; ${left.map((sv) => sv.name.toUpperCase()).join(', ')} runs elsewhere`
                : 'TTS and STT stopped; their VRAM is free',
              tone: 'info'
            }
      )
    } catch (err) {
      play('alert')
      toast({ label: 'VOICE SERVICES', detail: String(err), tone: 'alert' })
    } finally {
      setSwitching(null)
    }
  }
  const anyUp = services.some((sv) => sv.status === 'ready' || sv.status === 'starting')

  return (
    <div className="status">
      <button
        className="status-toggle"
        disabled={!!switching}
        aria-busy={!!switching}
        onClick={() => void toggleVoice()}
        title={
          voiceOff || !anyUp
            ? 'Click to start the voice services (TTS and STT)'
            : 'Click to stop the voice services (TTS and STT) and free their VRAM'
        }
      >
        {switching ? (
          <div className="led led-spin" aria-hidden="true" />
        ) : (
          <div className="led" data-status={status} />
        )}
        <div className="status-text">
          <span className="label">
            {switching
              ? switching === 'on'
                ? 'Starting voice services'
                : 'Stopping voice services'
              : voiceOff
                ? 'Voice services off · subtitles only'
                : tts && !tts.ok
                  ? 'Voice offline · subtitles only'
                  : 'Status'}
          </span>
          <span className="status-state">
            {talk !== 'off' && status === 'listening'
              ? `Talk · ${TALK_TEXT[talk]}`
              : STATUS_TEXT[status]}
          </span>
        </div>
        {/* Part of the switch: the whole bottom-left readout turns the voice services on / off */}
        <ServiceLights />
      </button>
    </div>
  )
}

function Meter(props: {
  label: string
  pct: number | null
  detail: string
  title?: string
  /** Small line under the bar (reset time, token counts) */
  sub?: string
  onClick?: () => void
}): React.JSX.Element {
  const pct = props.pct ?? 0
  const cells = Math.round(pct * 16)
  const level = pct > 0.95 ? 'critical' : pct > 0.8 ? 'warn' : 'ok'
  return (
    <div
      className="meter"
      data-level={level}
      data-clickable={props.onClick ? '1' : '0'}
      title={props.title}
      onClick={props.onClick}
    >
      <div className="meter-head">
        <span className="label">{props.label}</span>
        <span className="meter-value">
          {props.pct === null ? (
            '—'
          ) : /^\d+%/.test(props.detail) ? (
            <>
              <RollingNumber value={pct * 100} format={(v) => `${Math.round(v)}%`} />
              {props.detail.replace(/^\d+%/, '')}
            </>
          ) : (
            props.detail
          )}
        </span>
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
      <div className="meter-sub">{props.sub || '\u00a0'}</div>
    </div>
  )
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** When a usage window resets, spelled out: resets today 18:40 / tomorrow 01:00 / Thu 09:00. */
function resetAt(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const day = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(d) - day(new Date())) / 86_400_000)
  const when = diff <= 0 ? 'today' : diff === 1 ? 'tomorrow' : WEEKDAYS[d.getDay()]
  return `resets ${when} ${hm}`
}

function resetText(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const ms = d.getTime() - Date.now()
  if (ms <= 0) return 'Resetting now'
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const when = d.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  return `Resets in ${h > 0 ? `${h} h ` : ''}${m} min (${when})`
}

const openUsage = (): void => useStore.getState().setUsageOpen(true)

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
        sub={ctx ? `of ${Math.round(ctx.max / 1000)}k` : undefined}
      />
      {limits.fiveHour && (
        <Meter
          label="5H limit"
          pct={limits.fiveHour.utilization}
          detail={`${Math.round(limits.fiveHour.utilization * 100)}%`}
          sub={resetAt(limits.fiveHour.resetsAt)}
          title={`${limits.source ? `${limits.source} · ` : ''}${resetText(limits.fiveHour.resetsAt)}
Click for usage history`}
          onClick={openUsage}
        />
      )}
      {limits.week && (
        <Meter
          label="Week limit"
          pct={limits.week.utilization}
          detail={`${Math.round(limits.week.utilization * 100)}%`}
          sub={resetAt(limits.week.resetsAt)}
          title={`${limits.source ? `${limits.source} · ` : ''}${resetText(limits.week.resetsAt)}
Click for usage history`}
          onClick={openUsage}
        />
      )}
    </div>
  )
}
