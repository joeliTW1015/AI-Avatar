import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/store'
import { stopTalk, talkMeter, talkSendNow } from '../voice/talk'

/** dBFS range of the meter */
const DB_MIN = -65
const DB_MAX = -10
const NOTE_MS = 6000

const pos = (rms: number): number => {
  const db = 20 * Math.log10(Math.max(rms, 1e-6))
  return Math.min(1, Math.max(0, (db - DB_MIN) / (DB_MAX - DB_MIN)))
}

/**
 * What talk mode is doing, so speaking into it never feels like talking to a wall: the stage
 * (listening / hearing you / transcribing / she is talking), a live level meter with the mark
 * speech has to reach, and what was heard — or why nothing was.
 */
export function TalkIndicator(): React.JSX.Element | null {
  const talk = useStore((s) => s.talk)
  const note = useStore((s) => s.talkNote)
  const bargeIn = useStore((s) => s.settings?.voice.talk.bargeIn ?? true)
  const fill = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLDivElement>(null)
  const noise = useRef<HTMLDivElement>(null)
  const [herVoice, setHerVoice] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  // Redraw the meter every frame straight from talkMeter (no React state per frame).
  useEffect(() => {
    if (talk === 'off') return
    let raf = 0
    let lastHer = false
    const draw = (): void => {
      if (fill.current) {
        fill.current.style.transform = `scaleX(${pos(talkMeter.rms)})`
        fill.current.dataset.voice = talkMeter.voiced ? '1' : '0'
      }
      if (noise.current) noise.current.style.width = `${pos(talkMeter.floor) * 100}%`
      if (mark.current) {
        const t = talkMeter.threshold
        mark.current.style.left = `${(Number.isFinite(t) ? pos(t) : 1) * 100}%`
        mark.current.dataset.over = talkMeter.rms > t ? '1' : '0'
      }
      if (talkMeter.herVoice !== lastHer) {
        lastHer = talkMeter.herVoice
        setHerVoice(lastHer)
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [talk])

  // Let the last note expire.
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNow(Date.now()), NOTE_MS - (Date.now() - note.at) + 20)
    return () => clearTimeout(t)
  }, [note])

  // `now` only advances when a note expires, so a newer note always counts as fresh.
  const showNote = note !== null && now - note.at < NOTE_MS
  if (talk === 'off' && !showNote) return null

  const state =
    talk === 'off'
      ? 'Talk off'
      : talk === 'capturing'
        ? 'Hearing you…'
        : talk === 'transcribing'
          ? 'Transcribing…'
          : herVoice
            ? bargeIn
              ? 'She is talking · speak up to interrupt'
              : 'She is talking · wait for her'
            : 'Listening · speak any time'

  return (
    <div className="talk-indicator" data-state={talk} data-her={herVoice ? '1' : '0'} role="status">
      {talk !== 'off' && (
        <div className="talk-row">
          <span className="talk-dot" aria-hidden="true" />
          <span className="label talk-state">{state}</span>
          <div
            className="talk-meter"
            title="Grey band: room noise · line: what your voice must reach · blue: heard as a voice"
            aria-hidden="true"
          >
            <div className="talk-noise" ref={noise} />
            <div className="talk-fill" ref={fill} />
            <div className="talk-mark" ref={mark} />
          </div>
          {talk === 'capturing' && (
            <button
              className="btn-quiet talk-stop talk-send"
              onClick={() => talkSendNow()}
              title="Send what I'm saying now, without waiting for the pause"
            >
              Send
            </button>
          )}
          <button
            className="btn-quiet talk-stop"
            onClick={() => stopTalk()}
            title="Stop talk mode (Ctrl+Shift+M)"
          >
            Stop
          </button>
        </div>
      )}
      {showNote && note && (
        <div className="talk-note" data-kind={note.kind} key={note.n}>
          {note.kind === 'heard' ? <span className="label">Heard</span> : null}
          <span>{note.text}</span>
        </div>
      )}
    </div>
  )
}
