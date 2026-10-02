import { useEffect, useState } from 'react'
import { APP_NAME } from '../../../shared/app'
import { useStore } from '../store/store'
import { CyberLifeLogo } from './CyberLifeLogo'
import { useDecode } from './useDecode'

const BOOT_MS = 2600

function Line({ text, delay }: { text: string; delay: number }): React.JSX.Element {
  const shown = useDecode(text, 380, delay)
  return <div className="boot-line">{shown || ' '}</div>
}

/**
 * The CyberLife boot screen when the app opens (main window): logo, model, LED calibration and a
 * few status lines decoding in. Click or any key skips it; Settings → Avatar can turn it off.
 */
export function BootScreen(): React.JSX.Element | null {
  const enabled = useStore((s) => s.settings?.ui.dbh.boot)
  const services = useStore((s) => s.services)
  const [phase, setPhase] = useState<'on' | 'fading' | 'done'>('on')
  const [memory, setMemory] = useState<number | null>(null)

  useEffect(() => {
    void window.api.memoryGet().then((m) => setMemory(m.facts.length + m.recent.length))
  }, [])

  const finish = (): void => setPhase((p) => (p === 'on' ? 'fading' : p))

  useEffect(() => {
    if (enabled === false) {
      void window.api.bootDone()
      return
    }
    const t = setTimeout(finish, BOOT_MS)
    const skip = (): void => finish()
    window.addEventListener('keydown', skip, { once: true })
    return () => {
      clearTimeout(t)
      window.removeEventListener('keydown', skip)
    }
  }, [enabled])

  useEffect(() => {
    if (phase !== 'fading') return
    void window.api.bootDone()
    const t = setTimeout(() => setPhase('done'), 450)
    return () => clearTimeout(t)
  }, [phase])

  if (phase === 'done' || enabled === false) return null
  const tts = services.find((x) => x.name === 'tts')
  const voice = tts && ['ready', 'external'].includes(tts.status) ? 'ONLINE' : 'STANDBY'
  return (
    <div className="boot-screen" data-phase={phase} onMouseDown={finish}>
      <div className="boot-inner">
        <CyberLifeLogo className="boot-logo" />
        <svg className="boot-ring" viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="40" className="boot-ring-track" />
          <circle cx="50" cy="50" r="40" className="boot-ring-arc" />
        </svg>
        <div className="boot-lines">
          <Line text={APP_NAME.toUpperCase()} delay={150} />
          <Line text="RK200 · #684 842 971" delay={450} />
          <Line text="LED CALIBRATION ............ OK" delay={800} />
          <Line text={`MEMORY ...................... ${memory ?? '--'} ENTRIES`} delay={1100} />
          <Line text={`VOICE MODULE ................ ${voice}`} delay={1400} />
          <Line text="CLAUDE CODE LINK ............ OK" delay={1700} />
        </div>
        <div className="boot-hint label">Click to skip</div>
      </div>
    </div>
  )
}

/** The app is closing: a short shutdown screen while she says goodbye. */
export function ShutdownOverlay(): React.JSX.Element | null {
  const on = useStore((s) => s.shuttingDown)
  const title = useDecode(on ? 'SHUTTING DOWN' : '', 500)
  if (!on) return null
  return (
    <div className="boot-screen shutdown-screen" data-phase="on">
      <div className="boot-inner">
        <CyberLifeLogo className="boot-logo" />
        <div className="shutdown-title">{title}</div>
        <div className="boot-hint label">Thank you for choosing CyberLife</div>
      </div>
    </div>
  )
}
