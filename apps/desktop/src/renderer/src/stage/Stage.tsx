import { useEffect, useRef, useState } from 'react'
import { avatarStatus, sessionBusy, useStore } from '../store/store'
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
        // No entrance animation: the narrator opens with a welcome line and a smile.
        setProgress(null)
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
  // Project work pulls her gaze to the log; while chatting she stays with the user.
  const busy = useStore((s) => sessionBusy(s, 'work'))
  const status = useStore(avatarStatus)
  const setSpeaking = useStore((s) => s.setSpeaking)
  const volume = useStore((s) => s.settings?.voice.volume ?? 1)
  const lipSync = useStore((s) => s.settings?.voice.lipSync ?? 'visemes')
  const followCursor = useStore((s) => s.settings?.ui.followCursor ?? true)
  const stageLook = useStore((s) => s.settings?.ui.stageLook ?? 'menu')
  const awaiting = useStore((s) => s.permissions.length > 0)
  const gesture = useStore((s) => s.gesture)
  // Don't replay the last gesture when the stage remounts for a new character.
  const seenGesture = useRef(useStore.getState().gesture?.n)

  useEffect(() => {
    viewerRef.current?.setVolume(volume)
  }, [volume])

  useEffect(() => {
    viewerRef.current?.setLipSync(lipSync)
  }, [lipSync])

  useEffect(() => {
    viewerRef.current?.setFollowCursor(followCursor)
  }, [followCursor])

  useEffect(() => {
    viewerRef.current?.setLook(stageLook)
  }, [stageLook])

  useEffect(() => {
    if (gesture && gesture.n !== seenGesture.current) viewerRef.current?.playMotion(gesture.motion)
  }, [gesture])

  useEffect(() => {
    viewerRef.current?.setEmotion(emotion)
  }, [emotion])

  useEffect(() => {
    viewerRef.current?.setLed(LED_COLORS[status], status)
  }, [status])

  // Work pulls her attention to the log; an approval request turns her back to the user.
  useEffect(() => {
    viewerRef.current?.setGaze(busy && !awaiting ? 'panel' : 'user')
    viewerRef.current?.setBusy(busy && !awaiting)
  }, [busy, awaiting])

  useEffect(() => {
    const v = viewerRef.current
    if (!speech || !v) return
    let current = true
    setSpeaking(true)
    v.playMotion(speech.motion)
    const done = speech.stream
      ? v.speakStream(speech.id, speech.speech)
      : v.speak(speech.audio, speech.speech)
    done.finally(() => {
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
