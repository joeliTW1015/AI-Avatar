import { useEffect, useRef, useState } from 'react'
import { activePage, avatarStatus, useStore } from '../store/store'
import { Viewer } from './viewer'
import { VoiceStage, type Speaker } from './voiceStage'
import { stageRef } from './stageRef'
import { MODES } from './led'
import { isSplatScene } from '../../../shared/scenes'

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
  /** Her voice: the viewer, or with the 3D stage off a voice-only stage (no WebGL at all) */
  const voiceRef = useRef<Speaker | null>(null)
  // The pet window always draws her; only the main window's stage can be switched off. The
  // stage is remounted when this changes (App keys it), so it is fixed for this mount.
  const stage3d = useStore((s) => pet || (s.settings?.ui.stage3d ?? true))
  const [progress, setProgress] = useState<number | null>(stage3d ? 0 : null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    if (!stage3d) {
      const voice = new VoiceStage()
      voiceRef.current = voice
      stageRef.voice = voice
      // Once the viewer's context is gone, have the GPU process hand its pooled VRAM back.
      const release = window.setTimeout(() => void window.api.releaseGpu(), 1500)
      return () => {
        clearTimeout(release)
        voice.dispose()
        voiceRef.current = null
        if (stageRef.voice === voice) stageRef.voice = null
      }
    }
    const viewer = new Viewer(canvasRef.current!, pet)
    voiceRef.current = viewer
    stageRef.voice = viewer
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
      voiceRef.current = null
      if (stageRef.viewer === viewer) stageRef.viewer = null
      if (stageRef.voice === viewer) stageRef.voice = null
      if ((window as { __viewer?: unknown }).__viewer === viewer)
        delete (window as { __viewer?: unknown }).__viewer
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stage3d is fixed per mount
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
  const muted = useStore((s) => s.settings?.ui.muteAll ?? false)
  const lipSync = useStore((s) => s.settings?.voice.lipSync ?? 'visemes')
  // Off hides her in the pet window too (the pet is then an empty transparent window).
  const showModel = useStore((s) => s.settings?.ui.showModel ?? true)
  const ringRef = useRef<HTMLDivElement>(null)
  const statusRef = useRef<keyof typeof LED_COLORS>('idle')
  const followCursor = useStore((s) => s.settings?.ui.followCursor ?? true)
  // The menu look paints the scene behind her; the pet window needs to stay see-through.
  const stageLook = pet ? 'studio' : 'menu'
  const scene = useStore((s) => s.settings?.ui.scene ?? 'window-light')
  const sceneReload = useStore((s) => s.sceneReload)
  const sceneViews = useStore((s) => s.settings?.ui.sceneViews)
  const seenReload = useRef(sceneReload)
  const awaiting = useStore((s) => s.permissions.length > 0)
  const gesture = useStore((s) => s.gesture)
  // Don't replay the last gesture when the stage remounts for a new character.
  const seenGesture = useRef(useStore.getState().gesture?.n)

  useEffect(() => {
    voiceRef.current?.setVolume(volume)
  }, [volume])

  useEffect(() => {
    voiceRef.current?.setMuted(muted)
  }, [muted])

  useEffect(() => {
    voiceRef.current?.setLipSync(lipSync)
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
    const v = voiceRef.current
    if (!v || stage3d) return
    // The ring behaves like the LED at her temple: same colour per status, same circling speed,
    // flashing (alert, error) and pulse (talking); her voice only swells and brightens it.
    let spin = 0
    let arc = 66
    let last = performance.now()
    let time = 0
    v.onVoice = (level) => {
      const el = ringRef.current
      if (!el) return
      const status = statusRef.current
      const m = MODES[status]
      const now = performance.now()
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      time += dt
      spin = (spin + dt * m.speed * 360) % 360
      // A shorter bright arc for the busier modes, as the LED's tail gets shorter.
      arc += (60 / m.tail - arc) * Math.min(1, dt * 4)
      let gain = 1
      if (m.flash) gain = Math.sin(time * Math.PI * 2 * m.flash) > -0.2 ? 1 : 0.15
      else if (m.pulse) gain = 0.85 + 0.15 * Math.sin(time * Math.PI * 2 * m.pulse)
      el.style.setProperty('--voice', level.toFixed(3))
      el.style.setProperty('--spin', spin.toFixed(1))
      el.style.setProperty('--arc', arc.toFixed(1))
      el.style.setProperty('--gain', gain.toFixed(2))
      el.style.setProperty('--led', LED_COLORS[status])
    }
    return () => {
      v.onVoice = null
    }
  }, [stage3d, progress])

  useEffect(() => {
    viewerRef.current?.setFollowCursor(followCursor)
  }, [followCursor])

  // Scene first, so the first look shows it without a transition from the default.
  // Before the scene, so a turned photo shows turned from the start.
  useEffect(() => {
    if (sceneViews) viewerRef.current?.setSceneViews(sceneViews)
  }, [sceneViews])

  useEffect(() => {
    const again = sceneReload !== seenReload.current
    seenReload.current = sceneReload
    viewerRef.current?.setScene(scene, again)
  }, [scene, sceneReload])

  // A 3D scan shown for the first time leaves a thumbnail for Settings (once it has settled).
  useEffect(() => {
    const v = viewerRef.current
    if (!v || pet) return
    let timer = 0
    v.onSceneShown = (id) => {
      clearTimeout(timer)
      if (!isSplatScene(id)) return
      if (useStore.getState().splatScenes.find((s) => s.id === id)?.thumb) return
      timer = window.setTimeout(async () => {
        if (useStore.getState().settings?.ui.scene !== id) return
        const jpeg = await v.captureThumb()
        if (jpeg) await window.api.scenesThumb(id, new Uint8Array(await jpeg.arrayBuffer()))
      }, 1500)
    }
    return () => {
      clearTimeout(timer)
      v.onSceneShown = null
    }
  }, [pet, progress])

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
    statusRef.current = status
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
    const v = voiceRef.current
    if (!speech || !v) return
    let current = true
    setSpeaking(true)
    viewerRef.current?.playMotion(speech.motion)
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
      {stage3d && <canvas ref={canvasRef} />}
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
