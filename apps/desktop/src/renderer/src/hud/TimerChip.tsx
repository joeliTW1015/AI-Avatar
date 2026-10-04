import { useStore } from '../store/store'
import { left, useNow } from './timeText'

/** The last minute: the chip turns amber and pulses */
const SOON_MS = 60_000

/**
 * The reminder that rings next, as a slim line on the stage (under the music bar): countdown,
 * name, and a thin bar that runs down. A click opens the Reminders panel. A ringing reminder has
 * its own card, so the chip only shows the ones still counting down.
 */
export function TimerChip(): React.JSX.Element | null {
  const timers = useStore((s) => s.timers)
  const open = useStore((s) => s.timersOpen)
  const counting = timers.filter((t) => !t.ringing)
  const next = counting[0]
  const now = useNow(!!next)
  if (!next) return null
  const remaining = Math.max(0, next.at - now)
  const total = Math.max(1, next.at - next.createdAt)
  const more = counting.length - 1
  return (
    <button
      className="timer-chip"
      data-soon={remaining <= SOON_MS ? '1' : undefined}
      aria-pressed={open}
      aria-label={`Reminder ${next.label} in ${left(remaining)}`}
      title="Reminders"
      onClick={() => useStore.getState().setTimersOpen(!open)}
    >
      <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
        <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
        <path d="M6 3.4V6l1.8 1.1" fill="none" stroke="currentColor" strokeWidth="1.2" />
      </svg>
      <span className="timer-chip-left">{left(remaining)}</span>
      <span className="timer-chip-name">{next.label}</span>
      {more > 0 && <span className="timer-chip-more">+{more}</span>}
      <span
        className="timer-chip-bar"
        aria-hidden="true"
        style={{ width: `${Math.min(100, (remaining / total) * 100)}%` }}
      />
    </button>
  )
}
