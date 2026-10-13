import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/store'
import { attachClock } from './musicClock'

/** Music level while she speaks, and while a reminder rings */
const DUCK_SPEECH = 0.35
const DUCK_ALARM = 0.15

const trackUrl = (id: string): string =>
  `music://track/${id.split('/').map(encodeURIComponent).join('/')}`

/**
 * The music player: an <audio> element in the main window (it keeps playing while the window is
 * hidden for pet mode) that follows main's MusicState, through a gain node so the music can
 * fade under her voice and the alarm.
 */
export function MusicPlayer(): null {
  const music = useStore((s) => s.music)
  const volume = useStore((s) => s.settings?.music.volume ?? 0.6)
  const muted = useStore((s) => s.settings?.ui.muteAll ?? false)
  const duckOn = useStore((s) => s.settings?.music.duck ?? true)
  const ringing = useStore((s) => s.timers.some((t) => t.ringing))
  const [duck, setDuck] = useState(false)
  const audio = useRef<{ el: HTMLAudioElement; ctx: AudioContext; gain: GainNode } | null>(null)
  const loaded = useRef(-1)

  useEffect(() => {
    const el = new Audio()
    el.preload = 'auto'
    // music:// is another origin: without CORS the gain node below would pass only silence.
    el.crossOrigin = 'anonymous'
    const ctx = new AudioContext()
    const gain = ctx.createGain()
    gain.gain.value = 0
    ctx.createMediaElementSource(el).connect(gain).connect(ctx.destination)
    el.addEventListener('ended', () => void window.api.musicEnded())
    el.addEventListener('error', () => {
      if (el.getAttribute('src')) void window.api.musicEnded(true)
    })
    audio.current = { el, ctx, gain }
    attachClock(el)
    Object.assign(window, { __music: audio.current }) // debug handle (tests read the level)
    const off = window.api.onMusicDuck(setDuck)
    return () => {
      off()
      attachClock(null)
      el.pause()
      el.removeAttribute('src')
      void ctx.close()
      audio.current = null
    }
  }, [])

  useEffect(() => {
    const a = audio.current
    if (!a) return
    if (!music?.track) {
      a.el.pause()
      a.el.removeAttribute('src')
      loaded.current = -1
      return
    }
    // A new nonce means start this track from the top (next, previous, replay, a new pick).
    if (loaded.current !== music.nonce) {
      loaded.current = music.nonce
      a.el.src = trackUrl(music.track.id)
    }
    if (music.playing) {
      void a.ctx.resume()
      a.el.play().catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        console.error('[music] play failed:', err)
      })
    } else a.el.pause()
  }, [music])

  useEffect(() => {
    const a = audio.current
    if (!a) return
    const level =
      (muted ? 0 : volume) * (duckOn && duck ? DUCK_SPEECH : 1) * (ringing ? DUCK_ALARM : 1)
    a.gain.gain.setTargetAtTime(level, a.ctx.currentTime, 0.25)
  }, [volume, muted, duckOn, duck, ringing])

  return null
}
