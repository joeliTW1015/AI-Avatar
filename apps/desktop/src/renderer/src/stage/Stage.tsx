import { useEffect, useRef, useState } from 'react'
import { activePage, avatarStatus, useStore } from '../store/store'
import { Viewer } from './viewer'
import { stageRef } from './stageRef'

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
export function Stage({ variant = 'full' }: { variant?: 'full' | 'pet' }): React.JSX.Element {
  const pet = variant === 'pet'
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const viewerRef = useRef<Viewer | null>(null)
  const [progress, setProgress] = useState<number | null>(0)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    const viewer = new Viewer(canvasRef.current!, pet)
    viewerRef.current = viewer
    Object.assign(window, { __viewer: viewer }) // debug handle for devtools
    stageRef.viewer = viewer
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
      if (stageRef.viewer === viewer) stageRef.viewer = null
    }
  }, [pet])

  // Study pages shrink her into a corner portrait beside the reader.
  const pip = useStore((s) => !pet && activePage(s)?.mode === 'study' && s.studyView !== 'chat')
  useEffect(() => {
    viewerRef.current?.setPip(pip)
  }, [pip, progress])

  const speech = useStore((s) => s.speech)
  const emotion = useStore((s) => s.emotion)
  // Project work pulls her gaze to the log; while chatting she stays with the user.
  const busy = useStore((s) => s.busy && activePage(s)?.mode !== 'chat')
  const status = useStore(avatarStatus)
  const setSpeaking = useStore((s) => s.setSpeaking)
  const volume = useStore((s) => s.settings?.voice.volume ?? 1)
  const lipSync = useStore((s) => s.settings?.voice.lipSync ?? 'visemes')
  // Off hides her in the pet window too (the pet is then an empty transparent window).
  const showModel = useStore((s) => s.settings?.ui.showModel ?? true)
  // The pet window always draws her; only the main window's stage can be switched off.
  const stage3d = useStore((s) => pet || (s.settings?.ui.stage3d ?? true))
  const ringRef = useRef<HTMLDivElement>(null)
  const followCursor = useStore((s) => s.settings?.ui.followCursor ?? true)
  // The menu look paints the scene behind her; the pet window needs to stay see-through.
  const stageLook = pet ? 'studio' : 'menu'
  const scene = useStore((s) => s.settings?.ui.scene ?? 'window-light')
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
    viewerRef.current?.setModelVisible(showModel)
  }, [showModel, progress])

  useEffect(() => {
    viewerRef.current?.setActive(stage3d)
    viewerRef.current?.setRadio(!stage3d)
  }, [stage3d, progress])

  // With the stage off the ring behind the HUD is the only sign of her voice.
  useEffect(() => {
    const v = viewerRef.current
    if (!v || stage3d) return
    let spin = 0
    let last = performance.now()
    v.onVoice = (level) => {
      const el = ringRef.current
      if (!el) return
      const now = performance.now()
      // Slow turn while idle, faster and faster with her voice; continuous, so it never jumps.
      spin = (spin + ((now - last) / 1000) * (60 + level * 420)) % 360
      last = now
      el.style.setProperty('--voice', level.toFixed(3))
      el.style.setProperty('--spin', spin.toFixed(1))
    }
    return () => {
      v.onVoice = null
    }
  }, [stage3d, progress])

  useEffect(() => {
    viewerRef.current?.setFollowCursor(followCursor)
  }, [followCursor])

  // Scene first, so the first look shows it without a transition from the default.
  useEffect(() => {
    viewerRef.current?.setScene(scene)
  }, [scene])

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

  // High software instability: the LED flickers amber now and then (every 20–40 s).
  const unstable = useStore((s) => !pet && (s.bond?.instability ?? 0) >= 60)
  useEffect(() => {
    if (!unstable) return
    let t: ReturnType<typeof setTimeout>
    const next = (): void => {
      t = setTimeout(
        () => {
          viewerRef.current?.flickerLed()
          next()
        },
        20_000 + Math.random() * 20_000
      )
    }
    next()
    return () => clearTimeout(t)
  }, [unstable])

  // Work pulls her attention to the log; an approval request turns her back to the user.
  useEffect(() => {
    // The pet has no log beside her to look at.
    viewerRef.current?.setGaze(busy && !awaiting && !pet ? 'panel' : 'user')
    viewerRef.current?.setBusy(busy && !awaiting)
  }, [busy, awaiting, pet])

  useEffect(() => {
    const v = viewerRef.current
    if (!speech || !v) return
    let current = true
    setSpeaking(true)
    v.playMotion(speech.motion)
    const done = speech.stream
      ? v.speakStream(speech.id, speech.speech)
      : v.speak(speech.audio, speech.speech, speech.track)
    done.finally(() => {
      if (current) setSpeaking(false)
      // The narrator waits for this before starting the next line.
      void window.api.speechDone(speech.id)
    })
    return () => {
      current = false
    }
  }, [speech, setSpeaking])

  return (
    <>
      <canvas ref={canvasRef} />
      {!stage3d && (
        <div className="stage-off" ref={ringRef} aria-hidden="true">
          <div className="voice-ring">
            <svg viewBox="0 0 100 100">
              <circle className="voice-ring-track" cx="50" cy="50" r="42" />
              <circle className="voice-ring-arc" cx="50" cy="50" r="42" />
            </svg>
          </div>
        </div>
      )}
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
