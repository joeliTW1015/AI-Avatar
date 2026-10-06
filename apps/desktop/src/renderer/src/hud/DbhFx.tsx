import { useEffect, useState } from 'react'
import { useStore, type DbhMoment } from '../store/store'
import { playClip } from './sfx'

/** How long each moment stays on screen (ms) */
const LIFE = { mission: 2800 }

const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

/** A small instrument readout (027.1): flickers through numbers, then settles. */
function Readout({ value }: { value: number }): React.JSX.Element {
  const [shown, setShown] = useState(() => (still() ? value : Math.random() * 200))
  useEffect(() => {
    if (still()) return
    let n = 0
    const t = setInterval(() => {
      n++
      setShown(n >= 8 ? value : Math.random() * 200)
      if (n >= 8) clearInterval(t)
    }, 55)
    return () => clearInterval(t)
  }, [value])
  return <span className="dbhfx-readout">{shown.toFixed(1).padStart(5, '0')}</span>
}

const reading = (): number => Math.round((20 + Math.random() * 90) * 10) / 10

/** MISSION SUCCESSFUL / MISSION FAILED */
function Mission({ ok }: { ok: boolean }): React.JSX.Element {
  const [r] = useState(() => [reading(), reading(), reading()])
  return (
    <div className="dbhfx-mission" data-ok={ok ? '1' : '0'}>
      <div className="dbhfx-slab">
        <i />
        <i />
        <i />
      </div>
      <div className="dbhfx-mission-text">
        <span className="thin">Mission</span> <b>{ok ? 'Successful' : 'Failed'}</b>
      </div>
      {ok ? (
        <>
          <div className="dbhfx-r" data-at="tl">
            <Readout value={r[0]} />
          </div>
          <div className="dbhfx-r" data-at="bl">
            <Readout value={r[1]} />
          </div>
          <div className="dbhfx-r" data-at="br">
            <Readout value={r[2]} />
          </div>
        </>
      ) : (
        <div className="dbhfx-strike" />
      )}
    </div>
  )
}

function Moment({ m }: { m: DbhMoment }): React.JSX.Element {
  useEffect(() => {
    playClip(m.ok ? 'mission-success' : 'mission-failed', m.ok ? 'mission' : 'alert')
    const t = setTimeout(() => useStore.getState().dropMoment(m.id), LIFE[m.kind])
    return () => clearTimeout(t)
  }, [m])
  return <Mission ok={m.ok} />
}

/** Centre-stage moments from the game (mission results), one at a time. */
export function DbhFx(): React.JSX.Element | null {
  const m = useStore((s) => s.moments[0])
  if (!m) return null
  return (
    <div className="dbhfx" aria-live="polite" key={m.id}>
      <Moment m={m} />
    </div>
  )
}
