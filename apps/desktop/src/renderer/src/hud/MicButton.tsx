import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/store'
import { frameOf, Vad } from '../voice/vad'
import { wakeMeter, wakeStopNow } from '../voice/wake'

const BARS = 5
/** Dictation stops itself after this much silence following speech… */
const AUTO_STOP_MS = 1200
/** …or when nothing at all was said for this long */
const NOTHING_HEARD_S = 8

/**
 * Dictation: click (or Ctrl+M) to start recording, again to stop. The audio goes to the local STT
 * service, gets cleaned up by a small model, and lands in the input box via onText.
 * `shortcut={false}`: a secondary field's button that only reacts to clicks (Ctrl+M belongs to
 * the main input, and two listeners would start two recordings).
 */
export function MicButton({
  onText,
  shortcut = true
}: {
  onText: (text: string) => void
  shortcut?: boolean
}): React.JSX.Element | null {
  const enabled = useStore((s) => s.settings?.dictation.enabled ?? false)
  const dictating = useStore((s) => s.listening)
  const wake = useStore((s) => s.wake)
  // A request started by the wake word shows on the button like a dictation.
  const listening =
    wake === 'recording' || wake === 'transcribing'
      ? wake === 'recording'
        ? 'recording'
        : 'transcribing'
      : dictating
  const setListening = useStore((s) => s.setListening)
  const [levels, setLevels] = useState<number[]>(Array(BARS).fill(0))
  const rec = useRef<{
    mr: MediaRecorder
    stream: MediaStream
    ctx: AudioContext
    raf: number
  } | null>(null)
  const onTextRef = useRef(onText)

  const stop = (): void => rec.current?.mr.stop()

  const start = async (): Promise<void> => {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true }
      })
    } catch {
      useStore.getState().pushToast({
        label: 'MIC UNAVAILABLE',
        detail: 'The microphone is not available',
        tone: 'alert'
      })
      return
    }
    const ctx = new AudioContext()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 256
    const source = ctx.createMediaStreamSource(stream)
    source.connect(analyser)
    // A longer window for the voice detector (pitch needs a few periods of a low voice).
    const vadAnalyser = ctx.createAnalyser()
    vadAnalyser.fftSize = 2048
    source.connect(vadAnalyser)
    const buf = new Uint8Array(analyser.frequencyBinCount)
    const wave = new Float32Array(vadAnalyser.fftSize)
    // Stop by itself after a pause once something was said (or after a while of nothing).
    const vad = new Vad(AUTO_STOP_MS)
    let heard = false
    let silentFor = 0
    let last = performance.now()
    const tick = (): void => {
      analyser.getByteFrequencyData(buf)
      const step = Math.floor(buf.length / (BARS * 2))
      setLevels(Array.from({ length: BARS }, (_, i) => buf[(i + 1) * step] / 255))
      const now = performance.now()
      const dt = (now - last) / 1000
      last = now
      vadAnalyser.getFloatTimeDomainData(wave)
      const ev = vad.update(frameOf(wave, ctx.sampleRate), dt)
      if (ev === 'start') heard = true
      silentFor = vad.speaking ? 0 : silentFor + dt
      if ((heard && ev === 'end') || (!heard && silentFor > NOTHING_HEARD_S)) {
        rec.current?.mr.stop()
        return
      }
      if (rec.current) rec.current.raf = requestAnimationFrame(tick)
    }

    const chunks: Blob[] = []
    const mr = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' })
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    mr.onstop = async () => {
      const r = rec.current
      rec.current = null
      if (r) {
        cancelAnimationFrame(r.raf)
        r.stream.getTracks().forEach((t) => t.stop())
        void r.ctx.close()
      }
      setLevels(Array(BARS).fill(0))
      setListening('transcribing')
      try {
        const audio = await new Blob(chunks, { type: 'audio/webm' }).arrayBuffer()
        const { text } = await window.api.transcribe(audio)
        if (text) onTextRef.current(text)
        else
          useStore
            .getState()
            .pushToast({ label: 'NO SPEECH', detail: 'Nothing was heard', tone: 'warn' })
      } catch (err) {
        const msg = String((err as Error).message ?? err).replace(
          /^Error invoking remote method '[^']+': (Error: )?/,
          ''
        )
        useStore.getState().pushToast({ label: 'DICTATION FAILED', detail: msg, tone: 'alert' })
      } finally {
        setListening('off')
      }
    }
    rec.current = { mr, stream, ctx, raf: 0 }
    mr.start()
    setListening('recording')
    tick()
  }

  const toggle = (): void => {
    // A request started with the wake word: the button ends it.
    if (wake === 'recording') wakeStopNow()
    else if (wake === 'transcribing') return
    else if (dictating === 'recording') stop()
    else if (dictating === 'off') void start()
  }
  const toggleRef = useRef(toggle)
  // Keep the latest callbacks for the keyboard listener and the recorder's stop handler.
  useEffect(() => {
    onTextRef.current = onText
    toggleRef.current = toggle
  })

  useEffect(() => {
    if (!shortcut) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() === 'm' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        e.preventDefault()
        toggleRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shortcut])

  // The wake word's recording has no analyser here: follow its level.
  useEffect(() => {
    if (wake !== 'recording') return
    const id = setInterval(
      () =>
        setLevels(Array.from({ length: BARS }, (_, i) => wakeMeter.level * (0.5 + (i % 3) * 0.25))),
      80
    )
    return () => clearInterval(id)
  }, [wake])

  // Unmounting (e.g. the card folds) while recording ends the recording.
  useEffect(() => () => rec.current?.mr.stop(), [])

  if (!enabled) return null
  return (
    <button
      type="button"
      className="tool-btn mic-btn"
      data-state={listening}
      data-wake={wake === 'armed' ? 'armed' : undefined}
      onClick={toggle}
      disabled={listening === 'transcribing'}
      title={
        listening === 'recording'
          ? `Stop and transcribe${shortcut ? ' (Ctrl+M)' : ''}`
          : `Dictate${shortcut ? ' (Ctrl+M)' : ''}${wake === 'armed' ? ' — or say “Hey …” to start' : ''}`
      }
      aria-label="Dictation"
    >
      {listening === 'recording' ? (
        <span className="mic-levels" aria-hidden="true">
          {levels.map((l, i) => (
            <span key={i} style={{ transform: `scaleY(${0.25 + l * 1.5})` }} />
          ))}
        </span>
      ) : listening === 'transcribing' ? (
        <span className="mic-spin" aria-hidden="true" />
      ) : (
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
          <rect
            x="5.5"
            y="1.5"
            width="5"
            height="8.5"
            rx="2.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
        </svg>
      )}
    </button>
  )
}
