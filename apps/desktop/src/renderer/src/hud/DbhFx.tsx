import { useEffect, useState } from 'react'
import { useStore, type DbhMoment } from '../store/store'
import { playClip } from './sfx'
import { useDecode } from './useDecode'

/** How long each moment stays on screen (ms) */
const LIFE = { mission: 2800, unlock: 2900 }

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

/** A padlock in crosshairs that opens and turns blue: something new about the user. */
function Unlock({ label, detail }: { label: string; detail?: string }): React.JSX.Element {
  const [r] = useState(() => [reading(), reading()])
  const title = useDecode(label.toUpperCase(), 420)
  return (
    <div className="dbhfx-unlock">
      <svg className="dbhfx-cross" viewBox="0 0 360 160" aria-hidden="true">
        <line x1="60" y1="52" x2="170" y2="52" />
        <line x1="70" y1="8" x2="70" y2="62" />
        <line x1="76" y1="120" x2="200" y2="120" />
        <line x1="76" y1="96" x2="76" y2="130" />
        <line x1="210" y1="118" x2="320" y2="118" />
        <line x1="276" y1="84" x2="276" y2="150" />
      </svg>
      <div className="dbhfx-r" data-at="u1">
        <Readout value={r[0]} />
      </div>
      <div className="dbhfx-r" data-at="u2">
        <Readout value={r[1]} />
      </div>
      <svg className="dbhfx-lock" viewBox="0 0 32 40" aria-hidden="true">
        <path className="dbhfx-shackle" d="M8 18 V11 a8 8 0 0 1 16 0 V18" />
        <rect x="3" y="18" width="26" height="20" rx="2" />
      </svg>
      <div className="dbhfx-unlock-label">{title}</div>
      {detail && <div className="dbhfx-unlock-detail">{detail}</div>}
    </div>
  )
}

function Moment({ m }: { m: DbhMoment }): React.JSX.Element {
  useEffect(() => {
    if (m.kind === 'mission')
      playClip(m.ok ? 'mission-success' : 'mission-failed', m.ok ? 'mission' : 'alert')
    else playClip('unlock', 'unlock')
    const t = setTimeout(() => useStore.getState().dropMoment(m.id), LIFE[m.kind])
    return () => clearTimeout(t)
  }, [m])
  return m.kind === 'mission' ? <Mission ok={m.ok} /> : <Unlock label={m.label} detail={m.detail} />
}

/** Centre-stage moments from the game (mission results, unlocks), one at a time. */
export function DbhFx(): React.JSX.Element | null {
  const m = useStore((s) => s.moments[0])
  if (!m) return null
  return (
    <div className="dbhfx" aria-live="polite" key={m.id}>
      <Moment m={m} />
    </div>
  )
}
