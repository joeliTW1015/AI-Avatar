import { useSyncExternalStore } from 'react'

/**
 * Where the music player is in the current track, outside the app store: it changes four times a
 * second and only the progress bar cares. The player (MusicPlayer, main window) attaches its
 * <audio> element; the bar reads it and seeks through it.
 */
export interface MusicClock {
  /** Seconds played */
  t: number
  /** Track length in seconds (0 while unknown) */
  d: number
}

let el: HTMLAudioElement | null = null
let snap: MusicClock = { t: 0, d: 0 }
const subs = new Set<() => void>()

function update(): void {
  const t = el?.currentTime ?? 0
  const d = el && Number.isFinite(el.duration) ? el.duration : 0
  if (Math.abs(t - snap.t) < 0.2 && d === snap.d) return
  snap = { t, d }
  for (const s of subs) s()
}

const EVENTS = ['timeupdate', 'durationchange', 'loadedmetadata', 'emptied', 'seeked'] as const

/** The player's element (null when it goes away) */
export function attachClock(a: HTMLAudioElement | null): void {
  for (const ev of EVENTS) el?.removeEventListener(ev, update)
  el = a
  for (const ev of EVENTS) el?.addEventListener(ev, update)
  update()
}

/** Jump to a second of the current track */
export function seek(t: number): void {
  if (!el || !Number.isFinite(el.duration)) return
  el.currentTime = Math.max(0, Math.min(el.duration - 0.25, t))
  update()
}

/** Whether this window has the player (the main window; the pet does not) */
export const hasPlayer = (): boolean => el !== null

const subscribe = (cb: () => void): (() => void) => {
  subs.add(cb)
  return () => subs.delete(cb)
}

export function useMusicClock(): MusicClock {
  return useSyncExternalStore(subscribe, () => snap)
}
