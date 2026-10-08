import { useEffect, useRef, useState } from 'react'
import { MicButton } from './hud/MicButton'
import { TalkButton } from './hud/TalkButton'
import { TalkIndicator } from './hud/TalkIndicator'
import { startTalk, stopTalk, toggleTalk } from './voice/talk'
import { Subtitle } from './hud/StageHud'
import { AlarmCard } from './hud/AlarmCard'
import { MusicBar } from './hud/MusicBar'
import { ShutdownOverlay } from './hud/BootScreen'
import { DbhNotices } from './hud/DbhNotices'
import { DbhFx } from './hud/DbhFx'
import { PetNotices } from './hud/PetNotices'
import { PetWritten } from './hud/PetWritten'
import { TimerPanel } from './hud/TimerPanel'
import { MODE_NAME } from './hud/sessionText'
import { left, useNow } from './hud/timeText'
import { Stage } from './stage/Stage'
import { useBridge } from './store/bridge'
import { useSfx } from './hud/useSfx'
import { useWake } from './voice/useWake'
import { useGamepad } from './gamepad/useGamepad'
import { activePage, avatarStatus, switchTab, useStore } from './store/store'

/**
 * Pet mode: the avatar alone in a small transparent window, with her subtitles and a one-line
 * input. Anything that needs the full UI (approvals, the log) sends the user back to it.
 */
function PetApp(): React.JSX.Element {
  useBridge()
  useSfx()
  useGamepad()
  useWake(true)
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const characterRev = useStore((s) => s.characterRev)
  const timersOpen = useStore((s) => s.timersOpen)
  const next = useStore((s) => s.timers.find((t) => !t.ringing))
  const now = useNow(!!next)
  const busy = useStore((s) => s.busy)
  const page = useStore(activePage)
  const pages = useStore((s) => s.tabs)
  const mode = page?.mode ?? 'chat'
  const status = useStore(avatarStatus)

  useEffect(() => {
    window.api.getCharacter().then((c) => setName(c.name))
  }, [characterRev])

  const openFull = (): void => void window.api.togglePet(false)
  /** The pet talks to the active page; this steps through the open pages. */
  const nextPage = (): void => {
    const i = pages.findIndex((p) => p.id === page?.id)
    if (pages.length > 1) switchTab(pages[(i + 1) % pages.length].id)
  }

  // Take over talk mode if it was on in the full window.
  useEffect(() => {
    void window.api.talkWanted().then((on) => {
      if (on) void startTalk()
    })
    return () => stopTalk({ report: false })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() === 'm' && e.ctrlKey && e.shiftKey) {
        e.preventDefault()
        toggleTalk()
        return
      }
      if (e.key.toLowerCase() !== 'p' || !(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      void window.api.togglePet(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const autoSend = useStore((s) => s.settings?.dictation.autoSend ?? false)
  const inputRef = useRef<HTMLInputElement>(null)

  const submit = (value = text): void => {
    const t = value.trim()
    if (!t) return
    setText('')
    void window.api.send(t)
  }

  return (
    <div className="pet" data-status={status}>
      <div className="pet-stage">
        <Stage key={characterRev} variant="pet" />
      </div>
      <header
        className="pet-bar"
        title="Right-click here → Sticky window: keep the pet on top (set it each time the pet opens)"
      >
        <span className="label">{name}</span>
        <span className="pet-spacer" />
        <MusicBar compact />
        <button
          className="btn-quiet pet-timer"
          aria-pressed={timersOpen}
          onClick={() => useStore.getState().setTimersOpen(!timersOpen)}
          title={next ? `Next: ${next.label}` : 'Reminders'}
        >
          <span aria-hidden="true">◷</span>
          {next && <span className="pet-timer-left">{left(next.at - now)}</span>}
        </button>
        <button className="btn-quiet" onClick={openFull} title="Back to the full window (Ctrl+P)">
          Open
        </button>
        <button className="btn-quiet" onClick={openFull} aria-label="Close pet mode" title="Close">
          ×
        </button>
      </header>
      <Subtitle name={name} />
      <TalkIndicator />
      <PetNotices />
      <PetWritten />
      <DbhNotices />
      <DbhFx />
      <ShutdownOverlay />
      <TimerPanel compact />
      <AlarmCard />
      <form
        className="pet-input"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <button
          type="button"
          className="pet-mode label"
          data-mode={mode}
          onClick={page ? nextPage : openFull}
          title={
            page
              ? `${MODE_NAME[mode]} · ${page.name}${pages.length > 1 ? ' · click for the next page' : ''}`
              : 'No page open · open the full window'
          }
        >
          {page ? MODE_NAME[mode] : 'None'}
        </button>
        <TalkButton />
        <MicButton
          onText={(t) => {
            const next = text.trim() ? `${text.trimEnd()} ${t}` : t
            if (autoSend) submit(next)
            else {
              setText(next)
              inputRef.current?.focus()
            }
          }}
        />
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={!page}
          placeholder={
            !page
              ? 'No page open · Open'
              : busy
                ? 'Working…'
                : mode === 'chat'
                  ? `Say something to ${name}`
                  : mode === 'study'
                    ? `Ask about ${page.name}`
                    : 'Instruction'
          }
          onKeyDown={(e) => {
            if (e.key === 'Escape' && busy) void window.api.interrupt()
          }}
        />
      </form>
    </div>
  )
}

export default PetApp
