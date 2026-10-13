import { useEffect, useRef, useState } from 'react'
import { APP_NAME } from '../../../shared/app'
import { useStore } from '../store/store'
import { CyberLifeLogo } from './CyberLifeLogo'
import { playBoot } from './sfx'
import { useDecode } from './useDecode'

/** The boot sequence plays at least this long… */
const BOOT_MS = 2600
/** …and waits for her opening line to be ready, but never longer than this */
const BOOT_MAX_MS = 9000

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
  const bootSound = useStore((s) => s.settings?.ui.dbh.bootSound)
  const sfxVolume = useStore((s) =>
    s.settings?.ui.muteAll ? 0 : (s.settings?.ui.sfx.volume ?? 0.6)
  )
  const services = useStore((s) => s.services)
  const [phase, setPhase] = useState<'on' | 'fading' | 'done'>('on')
  const [memory, setMemory] = useState<number | null>(null)
  const [greeting, setGreeting] = useState(false)
  // Leave once the sequence has run for its minimum AND her opening line is ready (or at the limit)
  const gate = useRef({ minUp: false, ready: false })

  useEffect(() => {
    void window.api.memoryGet().then((m) => setMemory(m.facts.length + m.recent.length))
  }, [])

  const finish = (): void => setPhase((p) => (p === 'on' ? 'fading' : p))

  // The power-up sound, once, as soon as the settings say whether it is wanted.
  const sounded = useRef(false)
  useEffect(() => {
    if (sounded.current || enabled === undefined || bootSound === undefined) return
    sounded.current = true
    if (enabled && bootSound) playBoot('boot', sfxVolume)
  }, [enabled, bootSound, sfxVolume])

  useEffect(() => {
    if (enabled === false) {
      void window.api.bootDone()
      return
    }
    const min = setTimeout(() => {
      gate.current.minUp = true
      if (gate.current.ready) finish()
    }, BOOT_MS)
    const max = setTimeout(finish, BOOT_MAX_MS)
    const skip = (): void => finish()
    window.addEventListener('keydown', skip, { once: true })
    return () => {
      clearTimeout(min)
      clearTimeout(max)
      window.removeEventListener('keydown', skip)
    }
  }, [enabled])

  // Her opening line is prepared while this plays; ask until it is ready.
  useEffect(() => {
    if (enabled === false) return
    const t = setInterval(
      () =>
        void window.api.greetingReady().then((r) => {
          if (!r) return
          clearInterval(t)
          gate.current.ready = true
          setGreeting(true)
          if (gate.current.minUp) finish()
        }),
      250
    )
    return () => clearInterval(t)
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
        <CyberLifeLogo className="boot-logo" variant="stack" />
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
          <Line
            text={`HOST PROTOCOL ............. ${greeting ? 'READY' : 'LOADING'}`}
            delay={2000}
          />
        </div>
        <div className="boot-hint label">Click to skip</div>
      </div>
    </div>
  )
}

/** The app is closing: a short shutdown screen while she says goodbye. */
export function ShutdownOverlay(): React.JSX.Element | null {
  const on = useStore((s) => s.shuttingDown)
  const sound = useStore((s) => !!s.settings?.ui.dbh.bootSound)
  const sfxVolume = useStore((s) =>
    s.settings?.ui.muteAll ? 0 : (s.settings?.ui.sfx.volume ?? 0.6)
  )
  const title = useDecode(on ? 'SHUTTING DOWN' : '', 500)
  useEffect(() => {
    if (on && sound) playBoot('shutdown', sfxVolume)
    // Only when the overlay appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on])
  if (!on) return null
  return (
    <div className="boot-screen shutdown-screen" data-phase="on">
      <div className="boot-inner">
        <CyberLifeLogo className="boot-logo" variant="stack" />
        <div className="shutdown-title">{title}</div>
        <div className="boot-hint label">Thank you for choosing CyberLife</div>
      </div>
    </div>
  )
}
