import { useEffect } from 'react'
import { useStore } from '../store/store'
import { startAlarm, stopAlarm } from './sfx'

const clock = (ms: number): string =>
  new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/**
 * A reminder going off: its name in large type with Stop and +5 min. The alarm sound plays in
 * the window that got the alarm (the one showing her), pausing while she says it's time.
 */
export function AlarmCard(): React.JSX.Element | null {
  // Select the stable list and filter here (a filtered selector would re-render forever).
  const timers = useStore((s) => s.timers)
  const ringing = timers.filter((t) => t.ringing)
  const here = useStore((s) => s.alarmHere)
  const speaking = useStore((s) => s.speaking)
  const sound = here && ringing.length > 0 && !speaking

  useEffect(() => {
    if (sound) startAlarm()
    else stopAlarm()
  }, [sound])
  useEffect(() => () => stopAlarm(), [])

  const t = ringing[0]
  if (!t) return null
  return (
    <div className="alarm-card" role="alertdialog" aria-label={`Reminder: ${t.label}`}>
      <div className="alarm-head">
        <span className="alarm-pulse" aria-hidden="true" />
        <span className="label">Reminder · {clock(t.at)}</span>
        {ringing.length > 1 && <span className="label alarm-more">+{ringing.length - 1}</span>}
      </div>
      <div className="alarm-label">{t.label}</div>
      <div className="alarm-actions">
        <button className="btn btn-primary" onClick={() => void window.api.timersCancel(t.id)}>
          Stop
        </button>
        <button className="btn" onClick={() => void window.api.timersSnooze(t.id, 5)}>
          +5 min
        </button>
      </div>
    </div>
  )
}
