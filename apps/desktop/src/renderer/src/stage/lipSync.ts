// Adapted from semperai/amica (MIT, © 2023 Semper AI, pixiv Inc.) src/features/lipSync/lipSync.ts

import type { SpeechTrack } from '../../../shared/types'

const TIME_DOMAIN_DATA_LENGTH = 2048

/** Vowel shapes (the spectrum fallback can only tell these apart) */
export type Vowel = 'aa' | 'ih' | 'ou' | 'ee' | 'oh'
/** Every mouth shape: vowels plus consonants baked into the model (xps_to_glb.py) */
export type Viseme = Vowel | 'PP' | 'FF' | 'TH' | 'DD' | 'kk' | 'CH' | 'SS' | 'RR'
export type Visemes = Record<Viseme, number>

export const VOWELS: Vowel[] = ['aa', 'ih', 'ou', 'ee', 'oh']
export const VISEMES: Viseme[] = [...VOWELS, 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'RR']

/** Lip shapes plus how far the jaw is open (0–1); the jaw is turned by FaceRig, not a shape. */
export interface MouthFrame {
  shapes: Visemes
  jaw: number
}

/**
 * Vowel prototypes in a rough (openness, frontness) plane: openness follows the first formant
 * (energy in 550–1100 Hz vs 250–550 Hz), frontness the share of energy in the second-formant
 * band of front vowels (1.5–3.5 kHz). Placed so Chloe's TTS voice spreads over all five shapes
 * (measured on synthesized English: aa 30%, oh 23%, ou 22%, ee 14%, ih 11% of voiced frames).
 */
const PROTOTYPES: Record<Vowel, [number, number]> = {
  aa: [0.6, 0.3],
  ih: [0.3, 0.55],
  ee: [0.2, 0.85],
  oh: [0.35, 0.12],
  ou: [0.05, 0.02]
}
const SPREAD = 0.04

/** How far each shape opens the jaw (fraction of FaceRig's maximum) */
const JAW: Record<Viseme, number> = {
  aa: 1,
  oh: 0.8,
  ih: 0.5,
  ee: 0.4,
  ou: 0.35,
  kk: 0.3,
  RR: 0.3,
  DD: 0.25,
  TH: 0.2,
  CH: 0.15,
  SS: 0.1,
  FF: 0.08,
  PP: 0
}

/** IPA (espeak, as the phoneme recognizer writes it) → mouth shape */
const IPA: Record<string, Viseme> = {
  p: 'PP',
  b: 'PP',
  m: 'PP',
  f: 'FF',
  v: 'FF',
  θ: 'TH',
  ð: 'TH',
  t: 'DD',
  d: 'DD',
  n: 'DD',
  l: 'DD',
  ɾ: 'DD',
  ɫ: 'DD',
  k: 'kk',
  ɡ: 'kk',
  g: 'kk',
  ŋ: 'kk',
  x: 'kk',
  ʃ: 'CH',
  ʒ: 'CH',
  tʃ: 'CH',
  dʒ: 'CH',
  s: 'SS',
  z: 'SS',
  ɹ: 'RR',
  r: 'RR',
  ɚ: 'RR',
  ɝ: 'RR',
  ɑ: 'aa',
  a: 'aa',
  æ: 'aa',
  ʌ: 'aa',
  ɐ: 'aa',
  ə: 'aa',
  ɒ: 'oh',
  ɪ: 'ih',
  ɛ: 'ih',
  e: 'ih',
  ᵻ: 'ih',
  i: 'ee',
  j: 'ee',
  o: 'oh',
  ɔ: 'oh',
  u: 'ou',
  ʊ: 'ou',
  w: 'ou'
}
/** Weak vowels and h open the mouth less than their shape's usual amount */
const WEAK: Record<string, number> = { ə: 0.45, ɐ: 0.6, ᵻ: 0.6, h: 0.5 }

/** Map one recognized phone to a shape; h (and unknown symbols) keep the previous shape. */
function visemeOf(ph: string): Viseme | null {
  // Length and stress marks, tone digits and combining diacritics carry no mouth shape.
  const p = ph.normalize('NFD').replace(/[ːˈˌ.0-9]|\p{M}/gu, '')
  return IPA[p] ?? IPA[p.slice(0, 2)] ?? IPA[p[0]] ?? null
}

/** Lips start moving toward a sound this long before it is heard (seconds) */
const LEAD: Partial<Record<Viseme, number>> = { PP: 0.075, FF: 0.065, CH: 0.05, ou: 0.045 }
/** Shapes that need the jaw (nearly) shut: it closes faster for them, or the lips stretch */
const CLOSERS = new Set<Viseme>(['PP', 'FF'])
const LEAD_DEFAULT = 0.03
/** Time constants for blending toward a shape (seconds): lip closures are quick */
const TAU: Partial<Record<Viseme, number>> = { PP: 0.03, FF: 0.035, DD: 0.04, TH: 0.04 }
const TAU_DEFAULT = 0.055
/** Below this loudness for longer than PAUSE_S the mouth rests closed */
const QUIET = 0.08
const PAUSE_S = 0.12

interface TimedPhone {
  at: number
  v: Viseme | null
  weak: number
}

export interface PcmChunk {
  pcm: ArrayBuffer
  sampleRate: number
  /** Phonemes and pitch of this chunk (phoneme lip sync) */
  track?: SpeechTrack
}

const zero = (): Visemes => Object.fromEntries(VISEMES.map((v) => [v, 0])) as Visemes

/**
 * Plays audio (whole clips or streamed PCM) and reports mouth shapes that follow it: from a
 * phoneme timeline when the audio came with one, otherwise estimated from the spectrum.
 */
export class LipSync {
  readonly audio: AudioContext
  readonly analyser: AnalyserNode
  private readonly gain: GainNode
  private readonly out: GainNode
  /** Crossfade between her plain voice and the two-way-radio sound */
  private readonly dry: GainNode
  private readonly wet: GainNode
  private readonly data = new Float32Array(TIME_DOMAIN_DATA_LENGTH)
  private readonly freq: Float32Array<ArrayBuffer>
  private sources = new Set<AudioBufferSourceNode>()
  /** Bumped by stop(); a running stream checks it to notice it was superseded. */
  private generation = 0
  private smooth = zero()
  /** Vowel shape (weights summing to 1), smoothed slowly so shapes blend into each other. */
  private shape: Record<Vowel, number> = { aa: 1, ih: 0, ou: 0, ee: 0, oh: 0 }
  /** Mouth opening, closing faster than it opens so syllables separate. */
  private amp = 0
  /** Phoneme timeline in AudioContext time, oldest first */
  private phones: TimedPhone[] = []
  private pitches: { at: number; hz: number }[] = []
  private quietFor = 0
  /** Loudness of the current frame (0–1), for speech-driven face motion. */
  level = 0
  /** Use the phoneme timeline when there is one (false: spectrum only) */
  usePhonemes = true

  constructor() {
    this.audio = new AudioContext()
    this.analyser = this.audio.createAnalyser()
    this.analyser.fftSize = TIME_DOMAIN_DATA_LENGTH
    this.analyser.smoothingTimeConstant = 0.3
    this.freq = new Float32Array(this.analyser.frequencyBinCount)
    this.gain = this.audio.createGain()
    this.dry = this.audio.createGain()
    this.wet = this.audio.createGain()
    this.wet.gain.value = 0
    // Muting happens here, after the analyser's tap, so her mouth keeps moving in silence.
    this.out = this.audio.createGain()
    this.out.connect(this.audio.destination)
    this.gain.connect(this.dry).connect(this.out)
    this.buildRadio().connect(this.wet).connect(this.out)
  }

  /**
   * A phone / intercom colour: speech band 300 Hz – 3.4 kHz, a presence bump, light soft clipping
   * and a compressor. Kept mild so every word stays easy to understand.
   */
  private buildRadio(): AudioNode {
    const ctx = this.audio
    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 320
    hp.Q.value = 0.8
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 3400
    lp.Q.value = 0.8
    const mid = ctx.createBiquadFilter()
    mid.type = 'peaking'
    mid.frequency.value = 1700
    mid.Q.value = 0.9
    mid.gain.value = 4
    const clip = ctx.createWaveShaper()
    const curve = new Float32Array(1024)
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1
      curve[i] = Math.tanh(x * 2.2) / Math.tanh(2.2)
    }
    clip.curve = curve
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -24
    comp.ratio.value = 4
    comp.attack.value = 0.005
    comp.release.value = 0.12
    const makeup = ctx.createGain()
    makeup.gain.value = 1.3
    this.gain.connect(hp)
    hp.connect(lp).connect(mid).connect(clip).connect(comp).connect(makeup)
    return makeup
  }

  /** Two-way-radio colour on her voice (the 3D stage off): faded in over 0.25 s. */
  setRadio(on: boolean): void {
    const t = this.audio.currentTime
    for (const [g, v] of [
      [this.dry, on ? 0 : 1],
      [this.wet, on ? 1 : 0]
    ] as const) {
      g.gain.cancelScheduledValues(t)
      g.gain.setTargetAtTime(v, t, 0.08)
    }
  }

  /** Audio clock of what is being heard now (scheduled time minus output latency) */
  private heardTime(): number {
    return this.audio.currentTime - (this.audio.outputLatency || 0)
  }

  /** Add a chunk's phonemes and pitch, given when its audio starts playing. */
  private addTrack(track: SpeechTrack | undefined, at: number): void {
    if (!track) return
    for (const p of track.phones) {
      this.phones.push({ at: at + p.t, v: visemeOf(p.ph), weak: WEAK[p.ph[0]] ?? 1 })
    }
    for (const f of track.f0) this.pitches.push({ at: at + f.t, hz: f.hz })
  }

  /** Voice pitch being heard now (Hz), or null when unvoiced or unknown. */
  pitch(): number | null {
    const now = this.heardTime()
    // Drop what is long past; the nearest point within 25 ms counts.
    while (this.pitches.length && this.pitches[0].at < now - 0.5) this.pitches.shift()
    let best: { at: number; hz: number } | null = null
    for (const p of this.pitches) {
      if (p.at > now + 0.025) break
      if (Math.abs(p.at - now) <= 0.025) best = p
    }
    return best?.hz ?? null
  }

  /** Mouth for this frame: phoneme timeline when available, else the spectrum estimate. */
  frame(dt: number): MouthFrame {
    const vol = this.volume()
    this.level = vol
    if (this.usePhonemes && this.phones.length && this.sources.size) return this.fromPhones(dt, vol)
    const shapes = this.visemes(dt, vol)
    let jaw = 0
    for (const v of VOWELS) jaw += shapes[v] * JAW[v]
    return { shapes, jaw }
  }

  private fromPhones(dt: number, vol: number): MouthFrame {
    const now = this.heardTime()
    this.quietFor = vol < QUIET ? this.quietFor + dt : 0
    while (this.phones.length > 1 && this.phones[1].at < now - 1) this.phones.shift()
    // The latest phone whose (anticipated) onset has come; h and unknowns keep the shape before.
    let cur: TimedPhone | null = null
    let shape: Viseme | null = null
    for (const p of this.phones) {
      const lead = p.v ? (LEAD[p.v] ?? LEAD_DEFAULT) : LEAD_DEFAULT
      if (p.at - lead > now) break
      cur = p
      if (p.v) shape = p.v
    }
    const silent = !cur || this.quietFor > PAUSE_S
    const target = silent ? null : shape
    for (const v of VISEMES) {
      const goal = v === target ? 1 : 0
      const tau = goal > this.smooth[v] ? (TAU[v] ?? TAU_DEFAULT) : TAU_DEFAULT
      this.smooth[v] += (goal - this.smooth[v]) * Math.min(1, dt / tau)
    }
    // Jaw: the shape's own opening, scaled a little by loudness (stressed syllables open wider).
    const loud = 0.6 + 0.5 * Math.min(1, Math.pow(vol, 0.8))
    const jawGoal = target ? JAW[target] * (cur?.weak ?? 1) * loud : 0
    const close = target && CLOSERS.has(target) ? 50 : 26
    const ka = Math.min(1, dt * (jawGoal < this.amp ? close : 16))
    this.amp += (jawGoal - this.amp) * ka
    return { shapes: this.smooth, jaw: Math.min(1, this.amp) }
  }

  setVolume(v: number): void {
    this.gain.gain.value = v
  }

  /** Silence everything she says (lip sync keeps running) */
  setMuted(muted: boolean): void {
    this.out.gain.value = muted ? 0 : 1
  }

  /** Audio is playing. */
  get playing(): boolean {
    return this.sources.size > 0
  }

  /** RMS of the audio being played (0 when silent). */
  outputRms(): number {
    if (!this.sources.size) return 0
    this.analyser.getFloatTimeDomainData(this.data)
    let s = 0
    for (let i = 0; i < this.data.length; i++) s += this.data[i] * this.data[i]
    return Math.sqrt(s / this.data.length)
  }

  /** Mouth-open amount in [0, 1]. */
  volume(): number {
    if (!this.sources.size) return 0
    this.analyser.getFloatTimeDomainData(this.data)
    let v = 0
    for (let i = 0; i < this.data.length; i++) v = Math.max(v, Math.abs(this.data[i]))
    v = 1 / (1 + Math.exp(-45 * v + 5))
    return v < 0.1 ? 0 : v
  }

  /**
   * Vowel mouth shapes whose weights sum to the mouth opening. Shape and opening are smoothed
   * separately: the shape blends over ~110 ms (coarticulation), the opening snaps shut in ~35 ms
   * and opens in ~70 ms, so the lips meet between syllables.
   */
  visemes(dt: number, vol = this.volume()): Visemes {
    this.level = vol
    const target: Record<Vowel, number> = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }
    if (vol > 0) {
      this.analyser.getFloatFrequencyData(this.freq)
      const hz = this.audio.sampleRate / this.analyser.fftSize
      const band = (lo: number, hi: number): number => {
        let e = 0
        for (let i = Math.floor(lo / hz); i <= Math.ceil(hi / hz); i++)
          e += Math.pow(10, this.freq[i] / 10)
        return e
      }
      const low = band(250, 550)
      const mid = band(550, 1100)
      const high = band(1500, 3500)
      const total = low + mid + high || 1
      // Both ratios are heavily skewed toward 0; the square root spreads them out.
      const clamp = (v: number): number => Math.min(1, Math.max(0, v))
      const open = clamp((Math.sqrt(mid / (low + mid || 1)) - 0.1) / 0.6)
      const front = clamp((Math.sqrt(high / total) - 0.05) / 0.7)
      let sum = 0
      for (const v of VOWELS) {
        const [po, pf] = PROTOTYPES[v]
        const d2 = (open - po) ** 2 + (front - pf) ** 2
        target[v] = Math.exp(-d2 / SPREAD)
        sum += target[v]
      }
      const ks = Math.min(1, dt * 9)
      for (const v of VOWELS) this.shape[v] += (target[v] / (sum || 1) - this.shape[v]) * ks
    }
    // Loud syllables would pin the jaw open; compress the top of the range.
    const goal = Math.pow(vol, 1.25) * 0.92
    const ka = Math.min(1, dt * (goal < this.amp ? 30 : 14))
    this.amp += (goal - this.amp) * ka
    for (const v of VISEMES)
      this.smooth[v] = v in this.shape ? this.shape[v as Vowel] * this.amp : 0
    return this.smooth
  }

  stop(): void {
    this.generation++
    this.phones = []
    this.pitches = []
    for (const src of this.sources) {
      try {
        src.stop()
      } catch {
        // already stopped
      }
    }
    this.sources.clear()
  }

  private async ready(): Promise<void> {
    if (this.audio.state === 'suspended') await this.audio.resume()
  }

  /** Schedule a buffer; resolves when it finishes or is stopped. */
  private schedule(buffer: AudioBuffer, at: number): Promise<void> {
    const src = this.audio.createBufferSource()
    src.buffer = buffer
    src.connect(this.gain)
    src.connect(this.analyser)
    this.sources.add(src)
    return new Promise((resolve) => {
      src.addEventListener('ended', () => {
        this.sources.delete(src)
        resolve()
      })
      src.start(at)
    })
  }

  /** Resolves when playback ends or is superseded. */
  async play(buffer: ArrayBuffer, track?: SpeechTrack): Promise<void> {
    this.stop()
    const gen = this.generation
    await this.ready()
    const decoded = await this.audio.decodeAudioData(buffer)
    if (gen !== this.generation) return
    const at = this.audio.currentTime + 0.02
    this.addTrack(track, at)
    await this.schedule(decoded, at)
  }

  /**
   * Play 16-bit mono PCM chunks back to back as they arrive. A short lead-in absorbs network
   * jitter; resolves with the number of chunks played once the last one ends, or -1 when superseded.
   */
  async playStream(chunks: AsyncIterable<PcmChunk>): Promise<number> {
    this.stop()
    const gen = this.generation
    await this.ready()
    let played = 0
    let next = 0
    let last: Promise<void> = Promise.resolve()
    for await (const c of chunks) {
      if (gen !== this.generation) return -1
      const samples = new Int16Array(c.pcm, 0, Math.floor(c.pcm.byteLength / 2))
      if (!samples.length) continue
      const buf = this.audio.createBuffer(1, samples.length, c.sampleRate)
      const ch = buf.getChannelData(0)
      for (let i = 0; i < samples.length; i++) ch[i] = samples[i] / 32768
      next = Math.max(next, this.audio.currentTime + 0.08)
      this.addTrack(c.track, next)
      last = this.schedule(buf, next)
      next += buf.duration
      played++
    }
    await last
    return gen === this.generation ? played : -1
  }
}
