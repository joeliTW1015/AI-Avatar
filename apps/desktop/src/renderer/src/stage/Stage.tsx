import { useEffect, useRef, useState } from 'react'
import { avatarStatus, useStore } from '../store/store'
import { Viewer } from './viewer'

const LED_COLORS = {
  idle: '#2f8fd8',
  talking: '#2f8fd8',
  working: '#e0a01c',
  alert: '#d8433a',
  error: '#d8433a',
  listening: '#2f8fd8'
}

/**
 * The 3D avatar canvas. Mirrors store state into the viewer: speech, emotion, LED and gaze.
 * Remount (key) to load a different character.
 */
export function Stage(): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const viewerRef = useRef<Viewer | null>(null)
  const [progress, setProgress] = useState<number | null>(0)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    const viewer = new Viewer(canvasRef.current!)
    viewerRef.current = viewer
    Object.assign(window, { __viewer: viewer }) // debug handle for devtools
    let cancelled = false
    window.api
      .getCharacter()
      .then((info) => viewer.load(info, (p) => !cancelled && setProgress(p)))
      .then(() => {
        if (cancelled) return
        setProgress(null)
        viewer.playMotion('greeting')
      })
      .catch((err) => !cancelled && setLoadError(String(err?.message ?? err)))
    return () => {
      cancelled = true
      viewer.dispose()
      viewerRef.current = null
    }
  }, [])

  const speech = useStore((s) => s.speech)
  const emotion = useStore((s) => s.emotion)
  const busy = useStore((s) => s.busy)
  const status = useStore(avatarStatus)
  const setSpeaking = useStore((s) => s.setSpeaking)
  const volume = useStore((s) => s.settings?.voice.volume ?? 1)

  useEffect(() => {
    viewerRef.current?.setVolume(volume)
  }, [volume])

  useEffect(() => {
    viewerRef.current?.setEmotion(emotion)
  }, [emotion])

  useEffect(() => {
    viewerRef.current?.setLed(
      LED_COLORS[status],
      status === 'working' || status === 'alert' || status === 'error' || status === 'listening'
    )
  }, [status])

  useEffect(() => {
    viewerRef.current?.setGaze(busy ? 'panel' : 'user')
  }, [busy])

  useEffect(() => {
    const v = viewerRef.current
    if (!speech || !v) return
    let current = true
    setSpeaking(true)
    v.playMotion(speech.motion)
    v.speak(speech.audio, speech.speech).finally(() => {
      if (current) setSpeaking(false)
    })
    return () => {
      current = false
    }
  }, [speech, setSpeaking])

  return (
    <>
      <canvas ref={canvasRef} />
      {(progress !== null || loadError) && (
        <div className="stage-loading">
          <span className="label">
            {loadError
              ? `MODEL LOAD FAILED — ${loadError}`
              : `LOADING MODEL ${Math.round((progress ?? 0) * 100)}%`}
          </span>
        </div>
      )}
    </>
  )
}
