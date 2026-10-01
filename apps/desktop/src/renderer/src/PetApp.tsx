import { useEffect, useRef, useState } from 'react'
import type { SessionMode } from '../../shared/types'
import { MicButton } from './hud/MicButton'
import { TalkButton } from './hud/TalkButton'
import { TalkIndicator } from './hud/TalkIndicator'
import { startTalk, stopTalk, toggleTalk } from './voice/talk'
import { Subtitle } from './hud/StageHud'
import { Stage } from './stage/Stage'
import { useBridge } from './store/bridge'
import { useSfx } from './hud/useSfx'
import { avatarStatus, sessionBusy, useStore } from './store/store'

/**
 * Pet mode: the avatar alone in a small transparent window, with her subtitles and a one-line
 * input. Anything that needs the full UI (approvals, the log) sends the user back to it.
 */
function PetApp(): React.JSX.Element {
  useBridge()
  useSfx()
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const [mode, setMode] = useState<SessionMode>('chat')
  const characterRev = useStore((s) => s.characterRev)
  const awaiting = useStore((s) => s.permissions.length > 0)
  const busy = useStore((s) => sessionBusy(s, mode))
  const status = useStore(avatarStatus)

  useEffect(() => {
    window.api.getCharacter().then((c) => setName(c.name))
  }, [characterRev])

  const openFull = (): void => void window.api.togglePet(false)
  const modeRef = useRef(mode)
  useEffect(() => {
    modeRef.current = mode
  }, [mode])

  // Take over talk mode if it was on in the full window.
  useEffect(() => {
    void window.api.talkWanted().then((on) => {
      if (on) void startTalk(() => modeRef.current)
    })
    return () => stopTalk({ report: false })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() === 'm' && e.ctrlKey && e.shiftKey) {
        e.preventDefault()
        toggleTalk(() => modeRef.current)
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
    void window.api.send(t, undefined, mode)
  }

  return (
    <div className="pet" data-status={status}>
      <div className="pet-stage">
        <Stage key={characterRev} variant="pet" />
      </div>
      <header className="pet-bar">
        <span className="label">{name}</span>
        <span className="pet-spacer" />
        <button className="btn-quiet" onClick={openFull} title="Back to the full window (Ctrl+P)">
          Open
        </button>
        <button className="btn-quiet" onClick={openFull} aria-label="Close pet mode" title="Close">
          ×
        </button>
      </header>
      <Subtitle name={name} />
      <TalkIndicator />
      {awaiting && (
        <button className="pet-alert" onClick={openFull}>
          <span className="label">Approval needed</span> Open
        </button>
      )}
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
          onClick={() => setMode((m) => (m === 'chat' ? 'work' : 'chat'))}
          title={
            mode === 'chat'
              ? `Talking to ${name} · click for project work`
              : 'Project work · click to chat'
          }
        >
          {mode === 'chat' ? 'Chat' : 'Work'}
        </button>
        <TalkButton target={() => modeRef.current} />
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
          placeholder={
            busy ? 'Working…' : mode === 'chat' ? `Say something to ${name}` : 'Instruction'
          }
          onKeyDown={(e) => {
            if (e.key === 'Escape' && busy) void window.api.interrupt(mode)
          }}
        />
      </form>
    </div>
  )
}

export default PetApp
