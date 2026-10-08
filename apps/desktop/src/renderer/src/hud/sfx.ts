/**
 * Interface sounds in the spirit of the game's menus: soft, glassy and short — sine and
 * triangle tones with quick attacks, gentle detune and a touch of synthetic reverb, never
 * beeps. Everything is synthesized here (no game audio). Quiet by design; see settings.ui.sfx.
 */

import { ALARM_SOUNDS, DEFAULT_ALARM_SOUND } from '../../../shared/alarms'

export type Sfx =
  | 'hover'
  | 'click'
  | 'open'
  | 'close'
  | 'tab'
  | 'objective'
  | 'complete'
  | 'info'
  | 'warn'
  | 'alert'
  | 'listen'
  | 'unlisten'
  | 'unlock'
  | 'mission'
  | 'glitch'
  // actions
  | 'send'
  | 'done'
  | 'allow'
  | 'deny'
  | 'pick'
  | 'drop'
  | 'toggle'
  | 'slide'
  | 'scan'
  | 'card'
  | 'stop'
  // the CyberLife boot / shutdown sequences
  | 'boot'
  | 'shutdown'

let ctx: AudioContext | null = null
let out: GainNode | null = null
let verb: ConvolverNode | null = null
let volume = 0.5
let enabled = true
const lastAt = new Map<Sfx, number>()
/** The same sound never repeats faster than this (ms): hovers sweep, toasts arrive in bursts */
const MIN_GAP: Partial<Record<Sfx, number>> = {
  hover: 60,
  info: 400,
  click: 40,
  toggle: 60,
  slide: 80,
  pick: 80,
  drop: 80,
  done: 600
}

export function configureSfx(opts: { enabled: boolean; volume: number }): void {
  enabled = opts.enabled
  volume = opts.volume
  if (out) out.gain.value = volume * 0.35
}

/** A short, bright room: decaying stereo noise as an impulse response. */
function impulse(c: AudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(c.sampleRate * seconds)
  const buf = c.createBuffer(2, len, c.sampleRate)
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch)
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.5)
  }
  return buf
}

/** The context and the interface-sound bus (created on first use). */
function context(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext()
    out = ctx.createGain()
    out.gain.value = volume * 0.35
    out.connect(ctx.destination)
    verb = ctx.createConvolver()
    verb.buffer = impulse(ctx, 1.2)
    const wetGain = ctx.createGain()
    wetGain.gain.value = 0.28
    verb.connect(wetGain).connect(out)
  }
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

/** A sound that plays even with the interface sounds off (the boot / shutdown sequences) */
let forced = false

function audio(): { c: AudioContext; dry: GainNode; wet: AudioNode } | null {
  if ((!enabled && !forced) || volume <= 0) return null
  const c = context()
  return { c, dry: out!, wet: verb! }
}

/**
 * The alarm's own bus: its volume setting straight to the speakers (not scaled down like the
 * interface sounds), through a limiter so it can be loud without clipping.
 */
let alarmVolume = 0.85
let alarmSound: string = DEFAULT_ALARM_SOUND
let alarmBus: { gain: GainNode; wet: AudioNode } | null = null
function alarmAudio(): { c: AudioContext; dry: GainNode; wet: AudioNode } {
  const c = context()
  if (!alarmBus) {
    const limiter = c.createDynamicsCompressor()
    limiter.threshold.value = -10
    limiter.knee.value = 6
    limiter.ratio.value = 12
    limiter.attack.value = 0.003
    limiter.release.value = 0.2
    const gain = c.createGain()
    gain.gain.value = alarmVolume
    gain.connect(limiter).connect(c.destination)
    const v = c.createConvolver()
    v.buffer = impulse(c, 1.6)
    const wetGain = c.createGain()
    wetGain.gain.value = 0.35
    v.connect(wetGain).connect(gain)
    alarmBus = { gain, wet: v }
  }
  return { c, dry: alarmBus.gain, wet: alarmBus.wet }
}

export function configureAlarm(opts: { volume: number; sound?: string }): void {
  alarmVolume = opts.volume
  alarmSound = opts.sound ?? DEFAULT_ALARM_SOUND
  if (alarmBus) alarmBus.gain.gain.value = alarmVolume
}

interface Tone {
  /** Start offset (s) */
  at?: number
  freq: number
  /** Glide to this frequency over the tone */
  to?: number
  dur: number
  gain: number
  type?: OscillatorType
  /** Second oscillator detuned by this many cents (a soft chorus) */
  detune?: number
  attack?: number
  /** Share sent to the reverb */
  wet?: number
  /** The alarm bus (its own volume, plays even with interface sounds off) */
  alarm?: boolean
}

function tone(t: Tone): void {
  const a = t.alarm ? alarmAudio() : audio()
  if (!a) return
  const { c, dry, wet } = a
  const start = c.currentTime + (t.at ?? 0)
  const env = c.createGain()
  const attack = t.attack ?? 0.006
  env.gain.setValueAtTime(0, start)
  env.gain.linearRampToValueAtTime(t.gain, start + attack)
  env.gain.exponentialRampToValueAtTime(0.0001, start + t.dur)
  env.connect(dry)
  const send = c.createGain()
  send.gain.value = t.wet ?? 0.5
  env.connect(send).connect(wet)
  for (const cents of t.detune ? [-t.detune, t.detune] : [0]) {
    const o = c.createOscillator()
    o.type = t.type ?? 'sine'
    o.frequency.setValueAtTime(t.freq, start)
    if (t.to) o.frequency.exponentialRampToValueAtTime(t.to, start + t.dur * 0.8)
    o.detune.value = cents
    o.connect(env)
    o.start(start)
    o.stop(start + t.dur + 0.05)
  }
}

/** Filtered noise sweep (panel whoosh). */
function whoosh(rising: boolean, gain: number): void {
  const a = audio()
  if (!a) return
  const { c, dry, wet } = a
  const dur = 0.28
  const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate)
  const d = buf.getChannelData(0)
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  const src = c.createBufferSource()
  src.buffer = buf
  const bp = c.createBiquadFilter()
  bp.type = 'bandpass'
  bp.Q.value = 1.2
  const now = c.currentTime
  bp.frequency.setValueAtTime(rising ? 900 : 4200, now)
  bp.frequency.exponentialRampToValueAtTime(rising ? 4200 : 900, now + dur)
  const env = c.createGain()
  env.gain.setValueAtTime(0, now)
  env.gain.linearRampToValueAtTime(gain, now + dur * 0.35)
  env.gain.exponentialRampToValueAtTime(0.0001, now + dur)
  src.connect(bp).connect(env)
  env.connect(dry)
  env.connect(wet)
  src.start(now)
}

const SOUNDS: Record<Sfx, () => void> = {
  // A faint glassy tick, like the menu cursor passing an item.
  hover: () => tone({ freq: 3400, dur: 0.05, gain: 0.05, wet: 0.2 }),
  click: () => {
    tone({ freq: 1900, dur: 0.07, gain: 0.12, type: 'triangle', wet: 0.3 })
    tone({ freq: 2850, dur: 0.05, gain: 0.05, at: 0.012, wet: 0.3 })
  },
  open: () => {
    whoosh(true, 0.12)
    tone({ freq: 880, to: 1320, dur: 0.22, gain: 0.08, detune: 6, at: 0.04 })
  },
  close: () => {
    whoosh(false, 0.1)
    tone({ freq: 1320, to: 880, dur: 0.18, gain: 0.06, detune: 6 })
  },
  tab: () => tone({ freq: 1560, dur: 0.09, gain: 0.08, type: 'triangle', detune: 5 }),
  // The "objective updated" cue: two soft rising notes with a shimmer on top.
  objective: () => {
    tone({ freq: 659, dur: 0.5, gain: 0.1, detune: 7, attack: 0.02, wet: 0.7 })
    tone({ freq: 988, dur: 0.7, gain: 0.1, detune: 7, attack: 0.02, at: 0.11, wet: 0.7 })
    tone({ freq: 1976, dur: 0.6, gain: 0.03, at: 0.14, wet: 0.9 })
  },
  // Task complete: a resolved three-note rise.
  complete: () => {
    tone({ freq: 784, dur: 0.35, gain: 0.09, detune: 6, wet: 0.6 })
    tone({ freq: 1047, dur: 0.4, gain: 0.09, detune: 6, at: 0.09, wet: 0.6 })
    tone({ freq: 1568, dur: 0.8, gain: 0.08, detune: 6, at: 0.18, wet: 0.8 })
  },
  info: () => tone({ freq: 2093, dur: 0.12, gain: 0.05, wet: 0.5 }),
  // Amber: a short falling pair.
  warn: () => {
    tone({ freq: 880, dur: 0.18, gain: 0.09, type: 'triangle', detune: 8 })
    tone({ freq: 659, dur: 0.3, gain: 0.08, type: 'triangle', detune: 8, at: 0.12 })
  },
  // Red: a low pulse twice, the software instability feel without being shrill.
  alert: () => {
    for (const at of [0, 0.22]) {
      tone({ freq: 330, dur: 0.18, gain: 0.14, type: 'triangle', detune: 12, at, wet: 0.4 })
      tone({ freq: 659, dur: 0.14, gain: 0.05, at: at + 0.01, wet: 0.4 })
    }
  },
  listen: () => tone({ freq: 1175, to: 1760, dur: 0.16, gain: 0.08, detune: 5 }),
  unlisten: () => tone({ freq: 1760, to: 1175, dur: 0.16, gain: 0.06, detune: 5 }),
  // Fallbacks for the game clips (characters/_shared/sfx) when they aren't fetched.
  unlock: () => {
    tone({ freq: 1320, dur: 0.06, gain: 0.08, type: 'triangle' })
    tone({ freq: 1760, to: 2637, dur: 0.4, gain: 0.08, detune: 6, at: 0.08, wet: 0.7 })
  },
  mission: () => {
    whoosh(true, 0.1)
    for (const [f, at] of [
      [523, 0.05],
      [784, 0.12],
      [1175, 0.2]
    ])
      tone({ freq: f, dur: 0.9, gain: 0.07, detune: 8, at, attack: 0.03, wet: 0.8 })
  },
  // A message leaves: one quick rising tick.
  send: () => {
    tone({ freq: 1400, to: 2100, dur: 0.09, gain: 0.07, type: 'triangle', wet: 0.3 })
    tone({ freq: 2800, dur: 0.05, gain: 0.03, at: 0.05, wet: 0.5 })
  },
  // The answer is in: a soft resolved pair.
  done: () => {
    tone({ freq: 988, dur: 0.3, gain: 0.05, detune: 6, wet: 0.6 })
    tone({ freq: 1319, dur: 0.45, gain: 0.05, detune: 6, at: 0.08, wet: 0.7 })
  },
  allow: () => {
    tone({ freq: 1175, to: 1760, dur: 0.12, gain: 0.08, detune: 5, wet: 0.4 })
    tone({ freq: 2349, dur: 0.18, gain: 0.05, at: 0.07, wet: 0.7 })
  },
  deny: () => {
    tone({ freq: 740, to: 440, dur: 0.18, gain: 0.08, type: 'triangle', detune: 8, wet: 0.3 })
    tone({ freq: 330, dur: 0.14, gain: 0.05, at: 0.1, type: 'triangle' })
  },
  pick: () => tone({ freq: 1000, to: 1600, dur: 0.07, gain: 0.07, type: 'triangle', wet: 0.3 }),
  drop: () => {
    tone({ freq: 1600, to: 900, dur: 0.07, gain: 0.07, type: 'triangle', wet: 0.3 })
    tone({ freq: 2400, dur: 0.03, gain: 0.04, at: 0.06 })
  },
  toggle: () => {
    tone({ freq: 2200, dur: 0.04, gain: 0.07, type: 'triangle' })
    tone({ freq: 1650, dur: 0.05, gain: 0.05, at: 0.03, type: 'triangle' })
  },
  slide: () => tone({ freq: 1800, dur: 0.03, gain: 0.05, wet: 0.2 }),
  // The stage background changes: a scan sweeps through.
  scan: () => {
    whoosh(true, 0.14)
    tone({ freq: 400, to: 2400, dur: 0.5, gain: 0.04, type: 'sawtooth', attack: 0.06, wet: 0.8 })
  },
  // A card appears (briefing, question, chapter).
  card: () => {
    tone({ freq: 1568, dur: 0.3, gain: 0.06, detune: 6, wet: 0.8 })
    tone({ freq: 2349, dur: 0.4, gain: 0.04, at: 0.08, wet: 0.9 })
  },
  stop: () => {
    whoosh(false, 0.1)
    tone({ freq: 880, to: 440, dur: 0.2, gain: 0.06, type: 'triangle' })
  },
  // Power-up (≈2.6 s, like the boot screen): a low swell, a scan sweep, then a rising glassy
  // arpeggio that resolves into a bright chord as the last status line lands.
  boot: () => {
    tone({ freq: 82, to: 165, dur: 2.2, gain: 0.1, attack: 0.9, wet: 0.5 })
    whoosh(true, 0.1)
    tone({ freq: 200, to: 1800, dur: 1.6, gain: 0.03, type: 'sawtooth', attack: 0.5, wet: 0.8 })
    for (const [f, at] of [
      [523, 0.45],
      [659, 0.75],
      [784, 1.05],
      [988, 1.35],
      [1319, 1.65]
    ])
      tone({ freq: f, dur: 0.7, gain: 0.07, detune: 7, at, wet: 0.7 })
    for (const f of [659, 988, 1319, 1976])
      tone({ freq: f, dur: 1.6, gain: 0.05, detune: 6, at: 2.0, attack: 0.03, wet: 0.9 })
  },
  // Power-down (≈2 s): a falling answer to the boot arpeggio, then the low tone fades out.
  shutdown: () => {
    for (const [f, at] of [
      [1319, 0],
      [988, 0.28],
      [784, 0.56],
      [523, 0.84]
    ])
      tone({ freq: f, dur: 0.8, gain: 0.07, detune: 7, at, wet: 0.7 })
    whoosh(false, 0.1)
    tone({ freq: 165, to: 55, dur: 1.9, gain: 0.09, attack: 0.05, at: 0.3, wet: 0.5 })
  },
  glitch: () => {
    whoosh(false, 0.08)
    for (const at of [0, 0.07, 0.11])
      tone({ freq: 220 + Math.random() * 600, dur: 0.05, gain: 0.07, type: 'square', at, wet: 0.2 })
  }
}

/**
 * The game's own menu sounds for the interface (ui-* clips), with how loud each sits on the
 * interface bus. The clips are peak-normalized, so these keep a hover a whisper and an alert
 * clear. Sounds without a clip, or before it has loaded, use the synthesized ones.
 */
const UI_CLIPS: Partial<Record<Sfx, { clip: Clip; gain: number }>> = {
  hover: { clip: 'ui-hover', gain: 0.12 },
  click: { clip: 'ui-click', gain: 0.25 },
  tab: { clip: 'ui-tab', gain: 0.22 },
  open: { clip: 'ui-open', gain: 0.3 },
  close: { clip: 'ui-close', gain: 0.3 },
  listen: { clip: 'ui-listen', gain: 0.25 },
  unlisten: { clip: 'ui-unlisten', gain: 0.25 },
  info: { clip: 'ui-info', gain: 0.2 },
  objective: { clip: 'ui-objective', gain: 0.35 },
  complete: { clip: 'ui-complete', gain: 0.35 },
  warn: { clip: 'ui-warn', gain: 0.3 },
  alert: { clip: 'ui-alert', gain: 0.35 }
}

/** A decoded menu clip on the interface bus; false when it isn't ready (no waiting: hovers are instant). */
function playUiClip(name: Sfx): boolean {
  const ui = UI_CLIPS[name]
  const buf = ui && decoded.get(ui.clip)
  const a = buf ? audio() : null
  if (!ui || !buf || !a) return false
  const g = a.c.createGain()
  g.gain.value = ui.gain
  g.connect(a.dry)
  const src = a.c.createBufferSource()
  src.buffer = buf
  src.connect(g)
  src.start()
  return true
}

/** Play an interface sound (only in the window the user can see). */
export function play(name: Sfx): void {
  // Test hook: a page that sets window.__sfxLog = [] gets every requested sound name appended
  ;(window as unknown as { __sfxLog?: string[] }).__sfxLog?.push(name)
  if (!enabled || document.visibilityState !== 'visible') return
  const now = performance.now()
  if (now - (lastAt.get(name) ?? 0) < (MIN_GAP[name] ?? 0)) return
  lastAt.set(name, now)
  try {
    if (!playUiClip(name)) SOUNDS[name]()
  } catch {
    // audio unavailable
  }
}

/**
 * The boot or shutdown sound at the given interface volume — played whether or not the
 * interface sounds are on (Settings → CyberLife has its own switch for these). The game's own
 * clips (boot.ogg / shutdown.ogg, mixed by services/sfx/fetch-dbh-sfx.sh) when they are there,
 * else the synthesized ones.
 */
export function playBoot(name: 'boot' | 'shutdown', vol: number): void {
  if (document.visibilityState !== 'visible' || vol <= 0) return
  ;(window as unknown as { __sfxLog?: string[] }).__sfxLog?.push(name)
  const synth = (): void => {
    try {
      volume = vol
      if (out) out.gain.value = volume * 0.35
      forced = true
      SOUNDS[name]()
    } catch {
      // audio unavailable
    } finally {
      forced = false
    }
  }
  let c: AudioContext
  try {
    c = context()
  } catch {
    return
  }
  void loadClip(c, name).then((buf) => {
    if (!buf) return synth()
    if (!clipGain) {
      clipGain = c.createGain()
      clipGain.connect(c.destination)
    }
    clipGain.gain.value = vol * 0.8
    const src = c.createBufferSource()
    src.buffer = buf
    src.connect(clipGain)
    src.start()
  })
}

/* ---------- game clips ---------- */

/** Interface sounds cut from the game (services/sfx/fetch-dbh-sfx.sh; gitignored) */
export type Clip =
  | 'rel-up-big'
  | 'rel-down-big'
  | 'rel-up-small'
  | 'rel-down-small'
  | 'rel-state'
  | 'path-good'
  | 'path-bad'
  | 'instability'
  | 'mission-success'
  | 'mission-failed'
  | 'unlock'
  // the boot / shutdown sequences (mixed from the others)
  | 'boot'
  | 'shutdown'
  // the menu sounds (UI_CLIPS)
  | 'ui-hover'
  | 'ui-click'
  | 'ui-tab'
  | 'ui-open'
  | 'ui-close'
  | 'ui-listen'
  | 'ui-unlisten'
  | 'ui-info'
  | 'ui-objective'
  | 'ui-complete'
  | 'ui-warn'
  | 'ui-alert'
  // recorded reminder alarms (shared/alarms.ts)
  | 'alarm-ringtone'
  | 'alarm-phone'
  | 'alarm-rapid'

const clips = new Map<Clip, Promise<AudioBuffer | null>>()
/** Clips already decoded, for sounds that can't wait (play) */
const decoded = new Map<Clip, AudioBuffer>()
let clipGain: GainNode | null = null

function loadClip(c: AudioContext, name: Clip): Promise<AudioBuffer | null> {
  let p = clips.get(name)
  if (!p) {
    p = fetch(`avatar://assets/_shared/sfx/${name}.ogg`)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((b) => (b ? c.decodeAudioData(b) : null))
      .then((buf) => {
        if (buf) decoded.set(name, buf)
        return buf
      })
      .catch(() => null)
    clips.set(name, p)
  }
  return p
}

/**
 * A sound from the game, or the synthesized `fallback` when its clip isn't there. Same rules
 * as play(): interface sounds on, the window visible.
 */
export function playClip(name: Clip, fallback: Sfx): void {
  if (!enabled || volume <= 0 || document.visibilityState !== 'visible') return
  let c: AudioContext
  try {
    c = context()
  } catch {
    return
  }
  void loadClip(c, name).then((buf) => {
    if (!buf) return play(fallback)
    if (!clipGain) {
      clipGain = c.createGain()
      clipGain.connect(c.destination)
    }
    clipGain.gain.value = volume * 0.8
    const src = c.createBufferSource()
    src.buffer = buf
    src.connect(clipGain)
    src.start()
  })
}

/** Decode the game clips ahead of time so the first notice (or hover) isn't late or synthesized. */
export function preloadClips(): void {
  if (!enabled) return
  try {
    const c = context()
    for (const n of [
      'rel-up-big',
      'rel-down-big',
      'rel-up-small',
      'rel-down-small',
      'rel-state',
      'path-good',
      'path-bad',
      'instability',
      'mission-success',
      'mission-failed',
      'unlock',
      'boot',
      'shutdown',
      ...Object.values(UI_CLIPS).map((u) => u.clip)
    ] as Clip[])
      void loadClip(c, n)
  } catch {
    // audio unavailable
  }
}

/* ---------- reminder alarm ---------- */

/** The alarm rises from this share of full loudness to full over ALARM_SWELL seconds */
const ALARM_START = 0.6
const ALARM_SWELL = 30
/** Gap after a recorded alarm before it rings again (s) */
const FILE_GAP = 0.6

/** One round of a synthesized alarm at `level`, and how long until the next one (s) */
interface SynthAlarm {
  every: number
  round: (g: (x: number) => number) => void
}

const SYNTH_ALARMS: Record<string, SynthAlarm> = {
  // Two rising chirps, then a glassy high pulse ringing out in the reverb
  chime: {
    every: 1.6,
    round: (g) => {
      tone({ freq: 880, to: 1318, dur: 0.16, gain: g(0.42), detune: 9, alarm: true, wet: 0.5 })
      tone({
        freq: 1046,
        to: 1568,
        dur: 0.18,
        gain: g(0.42),
        detune: 9,
        at: 0.18,
        alarm: true,
        wet: 0.5
      })
      tone({ freq: 2637, dur: 0.5, gain: g(0.2), at: 0.42, alarm: true, wet: 0.95 })
      tone({ freq: 2637, dur: 0.6, gain: g(0.16), at: 0.62, alarm: true, wet: 0.95 })
      tone({
        freq: 659,
        dur: 0.7,
        gain: g(0.2),
        type: 'triangle',
        at: 0.42,
        detune: 14,
        alarm: true
      })
    }
  },
  // A bedside clock: four dry square beeps
  digital: {
    every: 1.3,
    round: (g) => {
      for (let i = 0; i < 4; i++)
        tone({
          freq: 1760,
          dur: 0.09,
          gain: g(0.26),
          type: 'square',
          at: i * 0.15,
          attack: 0.002,
          alarm: true,
          wet: 0.08
        })
    }
  },
  // A struck bell: inharmonic partials, the high ones dying first, struck twice
  bell: {
    every: 2.8,
    round: (g) => {
      const partials: [number, number, number][] = [
        [1, 0.5, 1.7],
        [2.01, 0.26, 1.2],
        [2.76, 0.22, 0.9],
        [5.4, 0.1, 0.5],
        [8.93, 0.06, 0.3]
      ]
      for (const at of [0, 1.1])
        for (const [r, gain, dur] of partials)
          tone({ freq: 523 * r, dur, gain: g(gain), at, attack: 0.003, alarm: true, wet: 0.55 })
    }
  },
  // A soft marimba-like run up and back down
  arpeggio: {
    every: 1.7,
    round: (g) => {
      const notes = [523, 659, 784, 1046, 1318, 1046, 784, 659]
      notes.forEach((freq, i) =>
        tone({
          freq,
          dur: 0.4,
          gain: g(0.3),
          type: 'triangle',
          at: i * 0.11,
          detune: 6,
          alarm: true,
          wet: 0.5
        })
      )
    }
  },
  // A sweeping scan, then a ping — the interface's own language
  scanner: {
    every: 1.5,
    round: (g) => {
      tone({
        freq: 360,
        to: 2200,
        dur: 0.55,
        gain: g(0.16),
        type: 'sawtooth',
        attack: 0.05,
        alarm: true,
        wet: 0.6
      })
      tone({ freq: 2349, dur: 0.5, gain: g(0.26), at: 0.52, alarm: true, wet: 0.9 })
      tone({ freq: 3136, dur: 0.6, gain: g(0.18), at: 0.7, alarm: true, wet: 0.95 })
    }
  },
  // Two alternating tones, urgent
  klaxon: {
    every: 1.4,
    round: (g) => {
      for (let i = 0; i < 4; i++)
        tone({
          freq: i % 2 ? 988 : 740,
          dur: 0.2,
          gain: g(0.22),
          type: 'square',
          at: i * 0.22,
          attack: 0.01,
          alarm: true,
          wet: 0.15
        })
    }
  }
}

/** The recorded alarm for `id` (a file under characters/_shared/sfx), or null when it isn't there */
function alarmClip(id: string): Promise<AudioBuffer | null> {
  const info = ALARM_SOUNDS.find((s) => s.id === id)
  return info?.file ? loadClip(alarmAudio().c, `alarm-${id}` as Clip) : Promise.resolve(null)
}

/** Which of the alarm sounds can be played here (recorded ones need their file) */
export async function availableAlarmSounds(): Promise<string[]> {
  const ok = await Promise.all(
    ALARM_SOUNDS.map(async (s) => (s.file ? !!(await alarmClip(s.id).catch(() => null)) : true))
  )
  return ALARM_SOUNDS.filter((_, i) => ok[i]).map((s) => s.id)
}

/** What one ring of `id` does, and its length: a synthesized round or a recorded clip */
async function alarmPlan(id: string): Promise<{ every: number; ring: (level: number) => void }> {
  const buf = await alarmClip(id).catch(() => null)
  if (buf) {
    return {
      every: buf.duration + FILE_GAP,
      ring: (level) => {
        const { c, dry } = alarmAudio()
        const gain = c.createGain()
        gain.gain.value = level
        const src = c.createBufferSource()
        src.buffer = buf
        src.connect(gain).connect(dry)
        src.start()
      }
    }
  }
  const synth = SYNTH_ALARMS[id] ?? SYNTH_ALARMS[DEFAULT_ALARM_SOUND]
  return { every: synth.every, ring: (level) => synth.round((x) => x * level) }
}

interface AlarmRun {
  timer?: ReturnType<typeof setInterval>
  startedAt: number
}
let alarm: AlarmRun | null = null
let previewTimer: ReturnType<typeof setTimeout> | null = null

/** Two rings of an alarm at full level (Settings → Sound → Reminder alarm preview). */
export function previewAlarm(id: string = alarmSound): void {
  if (previewTimer) clearTimeout(previewTimer)
  void alarmPlan(id)
    .then(({ every, ring }) => {
      ring(1)
      // A long recording is heard once; short ones twice
      if (every < 3.5) previewTimer = setTimeout(() => ring(1), every * 1000)
    })
    .catch(() => {
      // audio unavailable
    })
}

/** Start the reminder alarm (loops, slowly getting louder, until stopAlarm). */
export function startAlarm(): void {
  if (alarm) return
  const mine: AlarmRun = { startedAt: performance.now() }
  alarm = mine
  void alarmPlan(alarmSound)
    .then(({ every, ring }) => {
      if (alarm !== mine) return // stopped while the sound loaded
      const round = (): void => {
        const t = (performance.now() - mine.startedAt) / 1000
        try {
          ring(Math.min(1, ALARM_START + ((1 - ALARM_START) * t) / ALARM_SWELL))
        } catch {
          // audio unavailable
        }
      }
      round()
      mine.timer = setInterval(round, every * 1000)
    })
    .catch(() => {
      if (alarm === mine) alarm = null
    })
}

export function stopAlarm(): void {
  if (!alarm) return
  if (alarm.timer) clearInterval(alarm.timer)
  alarm = null
}

export function alarmOn(): boolean {
  return alarm !== null
}
