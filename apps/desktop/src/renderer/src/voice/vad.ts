/** −50 dBFS: anything quieter is never speech */
const MIN_SPEECH_RMS = 0.0032
/** Speech must stay above the threshold this long to count (s) */
const MIN_ONSET = 0.15
/** Level over the noise floor that can be speech */
const FLOOR_RATIO = 2
/** Periodicity (0–1) that marks a voiced frame; fans, hiss and traffic stay well below */
const VOICED = 0.5
/** Without voicing, a frame still counts when it is this far over the noise (shouted, plosives) */
const LOUD_RATIO = 8
/**
 * Once an utterance has started, looser rules keep it going (hysteresis): soft endings, unvoiced
 * consonants and quiet words in a noisy room fail the onset test but are still the user talking.
 */
const KEEP_FLOOR_RATIO = 1.5
const KEEP_VOICED = 0.35
const KEEP_LOUD_RATIO = 3
/** Silero VAD: probability that starts speech, and the lower one that keeps it going */
const P_ON = 0.5
const P_KEEP = 0.35
/** Noise floor: this percentile of the level over the last NOISE_WINDOW_S */
const NOISE_PERCENTILE = 0.15
const NOISE_WINDOW_S = 8

export interface VadFrame {
  /** Level (RMS) */
  rms: number
  /** Periodicity 0–1 (normalized autocorrelation peak in the voice pitch range) */
  voiced: number
}

/**
 * Voice-activity detection. With the STT service up, talk mode feeds it Silero VAD probabilities
 * (`updateProb`) — a neural detector that tells a voice from room noise. Otherwise (and for
 * dictation) it runs on its own (`update`), coping with a noisy room as follows: the noise floor is a low percentile of
 * the recent level (so steady noise is learned even while someone talks), and a frame only counts
 * as speech when it is clearly over that floor *and* periodic like a voice. An utterance ends after
 * `silenceMs` without speech frames — not when the level drops near silence, which never happens
 * with a fan running — or after `maxS` at most.
 */
export class Vad {
  floor = 0.002
  speaking = false
  private above = 0
  private below = 0
  private length = 0
  private history: number[] = []
  /** Seconds of clearly voiced frames in the current utterance (noise bursts have almost none) */
  voicedTime = 0
  private sinceFloor = 0

  constructor(
    public silenceMs: number,
    public maxS = 20
  ) {}

  threshold(gate = 0): number {
    return Math.max(this.floor * FLOOR_RATIO, MIN_SPEECH_RMS, gate)
  }

  /** Whether a frame sounds like speech at the current gate. */
  isSpeech(f: VadFrame, gate = 0): boolean {
    const th = this.threshold(gate)
    if (f.rms <= th) return false
    return f.voiced >= VOICED || f.rms > Math.max(this.floor * LOUD_RATIO, gate * 1.5)
  }

  /** Whether a frame keeps an utterance going (looser than isSpeech). */
  continues(f: VadFrame, gate = 0): boolean {
    const th = Math.max(this.floor * KEEP_FLOOR_RATIO, MIN_SPEECH_RMS, gate * 0.7)
    if (f.rms <= th) return false
    return f.voiced >= KEEP_VOICED || f.rms > this.floor * KEEP_LOUD_RATIO
  }

  /** Follow the room level (also when Silero decides; the meter shows the floor). */
  trackFloor(rms: number, dt: number): void {
    const keep = Math.ceil(NOISE_WINDOW_S / Math.max(dt, 0.005))
    this.history.push(rms)
    if (this.history.length > keep) this.history.splice(0, this.history.length - keep)
    this.sinceFloor += dt
    if (this.sinceFloor < 0.25 && this.history.length > 8) return
    this.sinceFloor = 0
    const sorted = [...this.history].sort((a, b) => a - b)
    const p = sorted[Math.floor(sorted.length * NOISE_PERCENTILE)] ?? rms
    this.floor = Math.min(0.08, Math.max(0.0005, p))
  }

  /** Feed one frame; returns 'start' / 'end' at the edges of an utterance. */
  update(f: VadFrame, dt: number, gate = 0, onset = MIN_ONSET): 'start' | 'end' | null {
    this.trackFloor(f.rms, dt)
    const speech = this.isSpeech(f, gate)
    const keep = speech || this.continues(f, gate)
    return this.step(speech, keep, speech && f.voiced >= VOICED, dt, onset)
  }

  /**
   * Feed one 32 ms Silero window (speech probability `p`) with the current level; the level
   * still has to beat `gate` while the avatar talks, since Silero hears her voice as speech too.
   */
  updateProb(p: number, rms: number, gate = 0, onset = 0.064): 'start' | 'end' | null {
    const dt = 0.032
    const speech = p >= P_ON && rms > gate
    const keep = p >= P_KEEP && rms > gate * 0.7
    return this.step(speech, keep, speech, dt, onset)
  }

  private step(
    speech: boolean,
    keep: boolean,
    voiced: boolean,
    dt: number,
    onset: number
  ): 'start' | 'end' | null {
    if (!this.speaking) {
      // Brief dips between syllables don't reset the onset count.
      this.above = speech ? this.above + dt : Math.max(0, this.above - dt * 0.5)
      if (this.above >= onset) {
        this.speaking = true
        this.below = 0
        this.length = 0
        this.voicedTime = this.above
        return 'start'
      }
      return null
    }
    this.length += dt
    this.below = keep ? 0 : this.below + dt
    if (voiced) this.voicedTime += dt
    if (this.below * 1000 >= this.silenceMs || this.length >= this.maxS) {
      this.speaking = false
      this.above = 0
      return 'end'
    }
    return null
  }

  /** End the current utterance now (the user asked to send it). */
  cut(): void {
    this.speaking = false
    this.above = 0
    this.below = 0
  }

  reset(): void {
    this.cut()
    this.history = []
  }
}

export function rmsOf(buf: Float32Array): number {
  let s = 0
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i]
  return Math.sqrt(s / Math.max(1, buf.length))
}

/**
 * How periodic a frame is in the range of a speaking voice (70–400 Hz): the normalized
 * autocorrelation peak of a band-passed ~16 kHz copy of the frame. Measured on speech mixed with
 * fan noise at 10 dB SNR: speech median ~0.70, noise 99th percentile ~0.52.
 */
export function voicingOf(buf: Float32Array, sampleRate: number): number {
  const step = Math.max(1, Math.round(sampleRate / 16000))
  const rate = sampleRate / step
  const n = Math.floor(buf.length / step)
  if (n < 64) return 0
  const x = new Float32Array(n)
  let mean = 0
  for (let i = 0; i < n; i++) {
    let s = 0
    for (let k = 0; k < step; k++) s += buf[i * step + k]
    x[i] = s / step
    mean += x[i]
  }
  mean /= n
  for (let i = 0; i < n; i++) x[i] -= mean
  // Band-pass to where a voice's lower harmonics live: a high-pass at ~100 Hz removes rumble
  // (strongly self-similar at short lags, it would pass for a voice) and two low-passes at
  // ~900 Hz drop the hiss that would bury the period.
  const a = Math.exp((-2 * Math.PI * 100) / rate)
  let py = 0
  let px = 0
  for (let i = 0; i < n; i++) {
    const y = a * (py + x[i] - px)
    px = x[i]
    py = y
    x[i] = y
  }
  const b = Math.exp((-2 * Math.PI * 900) / rate)
  for (let pass = 0; pass < 2; pass++) {
    let y = 0
    for (let i = 0; i < n; i++) {
      y = (1 - b) * x[i] + b * y
      x[i] = y
    }
  }
  const lo = Math.floor(rate / 400)
  const hi = Math.min(Math.floor(rate / 70), n - 32)
  let best = 0
  for (let lag = lo; lag <= hi; lag++) {
    let xy = 0
    let xx = 0
    let yy = 0
    for (let i = 0; i + lag < n; i++) {
      xy += x[i] * x[i + lag]
      xx += x[i] * x[i]
      yy += x[i + lag] * x[i + lag]
    }
    const r = xy / Math.sqrt(xx * yy + 1e-12)
    if (r > best) best = r
  }
  return best
}

/** Level and voicing of one frame. */
export function frameOf(buf: Float32Array, sampleRate: number): VadFrame {
  return { rms: rmsOf(buf), voiced: voicingOf(buf, sampleRate) }
}
