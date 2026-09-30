import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/store'

const BARS = 5

/**
 * Dictation: click (or Ctrl+M) to start recording, again to stop. The audio goes to the local STT
 * service, gets cleaned up by a small model, and lands in the input box via onText.
 */
export function MicButton({
  onText
}: {
  onText: (text: string) => void
}): React.JSX.Element | null {
  const enabled = useStore((s) => s.settings?.dictation.enabled ?? false)
  const listening = useStore((s) => s.listening)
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
    ctx.createMediaStreamSource(stream).connect(analyser)
    const buf = new Uint8Array(analyser.frequencyBinCount)
    const tick = (): void => {
      analyser.getByteFrequencyData(buf)
      const step = Math.floor(buf.length / (BARS * 2))
      setLevels(Array.from({ length: BARS }, (_, i) => buf[(i + 1) * step] / 255))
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
    if (listening === 'recording') stop()
    else if (listening === 'off') void start()
  }
  const toggleRef = useRef(toggle)
  // Keep the latest callbacks for the keyboard listener and the recorder's stop handler.
  useEffect(() => {
    onTextRef.current = onText
    toggleRef.current = toggle
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() === 'm' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        toggleRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      rec.current?.mr.stop()
    }
  }, [])

  if (!enabled) return null
  return (
    <button
      className="tool-btn mic-btn"
      data-state={listening}
      onClick={toggle}
      disabled={listening === 'transcribing'}
      title={listening === 'recording' ? 'Stop and transcribe (Ctrl+M)' : 'Dictate (Ctrl+M)'}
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
