/**
 * Interface sounds in the spirit of the game's menus: soft, glassy and short — sine and
 * triangle tones with quick attacks, gentle detune and a touch of synthetic reverb, never
 * beeps. Everything is synthesized here (no game audio). Quiet by design; see settings.ui.sfx.
 */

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

let ctx: AudioContext | null = null
let out: GainNode | null = null
let verb: ConvolverNode | null = null
let volume = 0.5
let enabled = true
const lastAt = new Map<Sfx, number>()
/** The same sound never repeats faster than this (ms): hovers sweep, toasts arrive in bursts */
const MIN_GAP: Partial<Record<Sfx, number>> = { hover: 60, info: 400, click: 40 }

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

function audio(): { c: AudioContext; dry: GainNode; wet: AudioNode } | null {
  if (!enabled || volume <= 0) return null
  const c = context()
  return { c, dry: out!, wet: verb! }
}

/**
 * The alarm's own bus: its volume setting straight to the speakers (not scaled down like the
 * interface sounds), through a limiter so it can be loud without clipping.
 */
let alarmVolume = 0.85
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

export function configureAlarm(opts: { volume: number }): void {
  alarmVolume = opts.volume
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
  unlisten: () => tone({ freq: 1760, to: 1175, dur: 0.16, gain: 0.06, detune: 5 })
}

/** Play an interface sound (only in the window the user can see). */
export function play(name: Sfx): void {
  if (!enabled || document.visibilityState !== 'visible') return
  const now = performance.now()
  if (now - (lastAt.get(name) ?? 0) < (MIN_GAP[name] ?? 0)) return
  lastAt.set(name, now)
  try {
    SOUNDS[name]()
  } catch {
    // audio unavailable
  }
}

/* ---------- reminder alarm ---------- */

/** Seconds between two rounds of the alarm */
const ALARM_EVERY = 1.6
/** The alarm grows from this share of full loudness to full over ALARM_SWELL seconds */
const ALARM_START = 0.6
const ALARM_SWELL = 30
let alarm: { timer: ReturnType<typeof setInterval>; startedAt: number } | null = null

/** One round: two rising chirps, then a glassy high pulse ringing out in the reverb. */
function alarmRound(level: number): void {
  const g = (x: number): number => x * level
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
  tone({ freq: 659, dur: 0.7, gain: g(0.2), type: 'triangle', at: 0.42, detune: 14, alarm: true })
}

/** Two rounds of the alarm at full level (Settings → Sound preview). */
export function previewAlarm(): void {
  try {
    alarmRound(1)
    setTimeout(() => alarmRound(1), ALARM_EVERY * 1000)
  } catch {
    // audio unavailable
  }
}

/** Start the reminder alarm (loops, slowly getting louder, until stopAlarm). */
export function startAlarm(): void {
  if (alarm) return
  const startedAt = performance.now()
  const round = (): void => {
    const t = (performance.now() - startedAt) / 1000
    try {
      alarmRound(Math.min(1, ALARM_START + ((1 - ALARM_START) * t) / ALARM_SWELL))
    } catch {
      // audio unavailable
    }
  }
  round()
  alarm = { timer: setInterval(round, ALARM_EVERY * 1000), startedAt }
}

export function stopAlarm(): void {
  if (!alarm) return
  clearInterval(alarm.timer)
  alarm = null
}

export function alarmOn(): boolean {
  return alarm !== null
}
