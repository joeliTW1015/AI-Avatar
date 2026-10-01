import { useEffect, useState } from 'react'
import { useStore } from '../store/store'
import { errText } from './tabs'
import { left, useNow } from './timeText'

/** Names offered for a reminder (a custom one can be typed) */
const PRESETS = ['休息結束', '去寫作業', '去洗澡', '去睡覺']
const MINUTES = [5, 10, 25, 45, 60]

/** Reminders: name it, ring in N minutes or at a time of day, and see / cancel the ones set. */
export function TimerPanel({ compact = false }: { compact?: boolean }): React.JSX.Element | null {
  const open = useStore((s) => s.timersOpen)
  return open ? <Panel compact={compact} /> : null
}

function Panel({ compact }: { compact: boolean }): React.JSX.Element {
  const timers = useStore((s) => s.timers)
  const [label, setLabel] = useState(PRESETS[0])
  const [kind, setKind] = useState<'in' | 'at'>('in')
  const [minutes, setMinutes] = useState(25)
  const [time, setTime] = useState(() => {
    const d = new Date(Date.now() + 60 * 60_000)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  })
  const [error, setError] = useState<string | null>(null)
  const now = useNow()
  const close = (): void => useStore.getState().setTimersOpen(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const add = async (): Promise<void> => {
    setError(null)
    try {
      if (kind === 'in') await window.api.timersAdd({ label, minutes })
      else {
        // A time already past today means tomorrow.
        const [h, m] = time.split(':').map(Number)
        const d = new Date()
        d.setHours(h, m, 0, 0)
        if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
        await window.api.timersAdd({ label, at: d.getTime() })
      }
    } catch (err) {
      setError(errText(err))
    }
  }

  return (
    <div
      className="timer-panel"
      data-compact={compact ? '1' : '0'}
      role="dialog"
      aria-label="Reminders"
    >
      <header className="timer-head">
        <span className="label">Reminders</span>
        <button className="float-x" onClick={close} aria-label="Close">
          ×
        </button>
      </header>
      <div className="timer-body">
        <div className="timer-presets">
          {PRESETS.map((p) => (
            <button key={p} className="chip" aria-pressed={label === p} onClick={() => setLabel(p)}>
              {p}
            </button>
          ))}
        </div>
        <input
          className="timer-name"
          value={label}
          maxLength={40}
          placeholder="Reminder name"
          onChange={(e) => setLabel(e.target.value)}
        />
        <div className="timer-when">
          <div className="modes" role="group" aria-label="When">
            <button aria-pressed={kind === 'in'} onClick={() => setKind('in')}>
              In
            </button>
            <button aria-pressed={kind === 'at'} onClick={() => setKind('at')}>
              At
            </button>
          </div>
          {kind === 'in' ? (
            <>
              <div className="timer-mins">
                {MINUTES.map((m) => (
                  <button
                    key={m}
                    className="chip"
                    aria-pressed={minutes === m}
                    onClick={() => setMinutes(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <input
                className="timer-num"
                type="number"
                min={1}
                max={1440}
                value={minutes}
                onChange={(e) => setMinutes(Math.max(1, Number(e.target.value) || 1))}
              />
              <span className="label">min</span>
            </>
          ) : (
            <input
              className="timer-num timer-time"
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          )}
        </div>
        {error && <div className="timer-error">{error}</div>}
        <button
          className="btn btn-primary timer-add"
          disabled={!label.trim()}
          onClick={() => void add()}
        >
          Set reminder
        </button>
        {timers.length > 0 && (
          <ul className="timer-list">
            {timers.map((t) => (
              <li key={t.id} data-ringing={t.ringing ? '1' : '0'}>
                <span className="timer-left">{t.ringing ? 'NOW' : left(t.at - now)}</span>
                <span className="timer-item-name">{t.label}</span>
                <span className="timer-at">
                  {new Date(t.at).toLocaleTimeString(undefined, {
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                </span>
                <button
                  className="float-x"
                  title="Cancel"
                  onClick={() => void window.api.timersCancel(t.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
