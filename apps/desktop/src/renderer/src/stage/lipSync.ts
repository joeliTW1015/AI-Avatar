// Adapted from semperai/amica (MIT, © 2023 Semper AI, pixiv Inc.) src/features/lipSync/lipSync.ts

const TIME_DOMAIN_DATA_LENGTH = 2048

export type Viseme = 'aa' | 'ih' | 'ou' | 'ee' | 'oh'
export type Visemes = Record<Viseme, number>

export const VISEMES: Viseme[] = ['aa', 'ih', 'ou', 'ee', 'oh']

/**
 * Vowel prototypes in a rough (openness, frontness) plane: openness follows the first formant
 * (energy in 550–1100 Hz vs 250–550 Hz), frontness the share of energy in the second-formant
 * band of front vowels (1.5–3.5 kHz). Placed so Chloe's TTS voice spreads over all five shapes
 * (measured on synthesized English: aa 30%, oh 23%, ou 22%, ee 14%, ih 11% of voiced frames).
 */
const PROTOTYPES: Record<Viseme, [number, number]> = {
  aa: [0.6, 0.3],
  ih: [0.3, 0.55],
  ee: [0.2, 0.85],
  oh: [0.35, 0.12],
  ou: [0.05, 0.02]
}
const SPREAD = 0.04

export interface PcmChunk {
  pcm: ArrayBuffer
  sampleRate: number
}

const zero = (): Visemes => ({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 })

/** Plays audio (whole clips or streamed PCM) and reports mouth shapes that follow it. */
export class LipSync {
  readonly audio: AudioContext
  readonly analyser: AnalyserNode
  private readonly gain: GainNode
  private readonly data = new Float32Array(TIME_DOMAIN_DATA_LENGTH)
  private readonly freq: Float32Array<ArrayBuffer>
  private sources = new Set<AudioBufferSourceNode>()
  /** Bumped by stop(); a running stream checks it to notice it was superseded. */
  private generation = 0
  private smooth = zero()
  /** Vowel shape (weights summing to 1), smoothed slowly so shapes blend into each other. */
  private shape: Visemes = { aa: 1, ih: 0, ou: 0, ee: 0, oh: 0 }
  /** Mouth opening, closing faster than it opens so syllables separate. */
  private amp = 0
  /** Loudness of the current frame (0–1), for speech-driven face motion. */
  level = 0

  constructor() {
    this.audio = new AudioContext()
    this.analyser = this.audio.createAnalyser()
    this.analyser.fftSize = TIME_DOMAIN_DATA_LENGTH
    this.analyser.smoothingTimeConstant = 0.3
    this.freq = new Float32Array(this.analyser.frequencyBinCount)
    this.gain = this.audio.createGain()
    this.gain.connect(this.audio.destination)
  }

  setVolume(v: number): void {
    this.gain.gain.value = v
  }

  /** Audio is playing. */
  get playing(): boolean {
    return this.sources.size > 0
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
  visemes(dt: number): Visemes {
    const vol = this.volume()
    this.level = vol
    const target = zero()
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
      for (const v of VISEMES) {
        const [po, pf] = PROTOTYPES[v]
        const d2 = (open - po) ** 2 + (front - pf) ** 2
        target[v] = Math.exp(-d2 / SPREAD)
        sum += target[v]
      }
      const ks = Math.min(1, dt * 9)
      for (const v of VISEMES) this.shape[v] += (target[v] / (sum || 1) - this.shape[v]) * ks
    }
    // Loud syllables would pin the jaw open; compress the top of the range.
    const goal = Math.pow(vol, 1.25) * 0.92
    const ka = Math.min(1, dt * (goal < this.amp ? 30 : 14))
    this.amp += (goal - this.amp) * ka
    for (const v of VISEMES) this.smooth[v] = this.shape[v] * this.amp
    return this.smooth
  }

  stop(): void {
    this.generation++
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
  async play(buffer: ArrayBuffer): Promise<void> {
    this.stop()
    const gen = this.generation
    await this.ready()
    const decoded = await this.audio.decodeAudioData(buffer)
    if (gen !== this.generation) return
    await this.schedule(decoded, 0)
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
      last = this.schedule(buf, next)
      next += buf.duration
      played++
    }
    await last
    return gen === this.generation ? played : -1
  }
}
