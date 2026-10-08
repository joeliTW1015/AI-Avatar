import { useEffect, useState } from 'react'
import { DEFAULT_BINDINGS, type PadAction } from '../../../shared/gamepad'
import { activePage, useStore } from '../store/store'
import { PadGlyph } from './PadGlyph'

/** Seconds of no pad input before the hints fade */
const IDLE_MS = 5000

type Hint = { buttons: number[]; label: string }

/**
 * The controller's button hints along the bottom while the pad is driving the UI: what the main
 * buttons do here (the permission dial, Settings, a study page, or the stage), with the buttons
 * the user bound. Fades after a few idle seconds.
 */
export function PadHints(): React.JSX.Element | null {
  const padMode = useStore((s) => s.padMode)
  const bound = useStore((s) => s.settings?.ui.gamepad.bindings)
  const dial = useStore((s) => s.permissions.length > 0)
  const settingsOpen = useStore((s) => s.settingsOpen)
  const study = useStore((s) => activePage(s)?.mode === 'study' && s.studyView !== 'chat')
  const [awake, setAwake] = useState(true)

  useEffect(() => {
    if (!padMode) return
    let t = setTimeout(() => setAwake(false), IDLE_MS)
    const on = (): void => {
      setAwake(true)
      clearTimeout(t)
      t = setTimeout(() => setAwake(false), IDLE_MS)
    }
    window.addEventListener('pad-input', on)
    return () => {
      clearTimeout(t)
      window.removeEventListener('pad-input', on)
    }
  }, [padMode])

  if (!padMode) return null
  const b = (a: PadAction): number => bound?.[a] ?? DEFAULT_BINDINGS[a]
  const hints: Hint[] = dial
    ? [
        { buttons: [15], label: 'Choose' },
        { buttons: [b('confirm')], label: 'Confirm' },
        { buttons: [b('back')], label: 'Deny' }
      ]
    : settingsOpen
      ? [
          { buttons: [13], label: 'Move' },
          { buttons: [b('confirm')], label: 'Select' },
          { buttons: [15], label: 'Adjust' },
          { buttons: [b('back')], label: 'Close' }
        ]
      : [
          { buttons: [b('confirm')], label: 'Select' },
          { buttons: [b('back')], label: 'Back' },
          { buttons: [b('mic')], label: 'Mic' },
          { buttons: [b('sessions')], label: 'Sessions' },
          { buttons: [b('prevPage'), b('nextPage')], label: 'Pages' },
          ...(study ? [{ buttons: [b('zoomOut'), b('zoomIn')], label: 'Zoom' }] : []),
          { buttons: [b('menu')], label: 'Settings' }
        ]
  return (
    <div className="pad-hints" data-awake={awake ? '1' : '0'} aria-hidden="true">
      {hints.map((h) => (
        <span key={h.label} className="pad-hint">
          {h.buttons.map((x) => (
            <PadGlyph key={x} button={x} size={20} />
          ))}
          <span className="label">{h.label}</span>
        </span>
      ))}
    </div>
  )
}
