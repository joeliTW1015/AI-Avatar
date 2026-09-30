// Adapted from semperai/amica (MIT, © 2023 Semper AI, pixiv Inc.) src/features/lipSync/lipSync.ts

const TIME_DOMAIN_DATA_LENGTH = 2048

/** Plays audio and exposes its loudness so the mouth can follow it. */
export class LipSync {
  readonly audio: AudioContext
  readonly analyser: AnalyserNode
  private readonly gain: GainNode
  private readonly data = new Float32Array(TIME_DOMAIN_DATA_LENGTH)
  private current: AudioBufferSourceNode | null = null

  constructor() {
    this.audio = new AudioContext()
    this.analyser = this.audio.createAnalyser()
    this.gain = this.audio.createGain()
    this.gain.connect(this.audio.destination)
  }

  setVolume(v: number): void {
    this.gain.gain.value = v
  }

  /** Mouth-open amount in [0, 1]. */
  volume(): number {
    if (!this.current) return 0
    this.analyser.getFloatTimeDomainData(this.data)
    let v = 0
    for (let i = 0; i < this.data.length; i++) v = Math.max(v, Math.abs(this.data[i]))
    v = 1 / (1 + Math.exp(-45 * v + 5))
    return v < 0.1 ? 0 : v
  }

  stop(): void {
    try {
      this.current?.stop()
    } catch {
      // already stopped
    }
    this.current = null
  }

  /** Resolves when playback ends or is superseded. */
  async play(buffer: ArrayBuffer): Promise<void> {
    this.stop()
    if (this.audio.state === 'suspended') await this.audio.resume()
    const decoded = await this.audio.decodeAudioData(buffer)
    const src = this.audio.createBufferSource()
    src.buffer = decoded
    src.connect(this.gain)
    src.connect(this.analyser)
    this.current = src
    return new Promise((resolve) => {
      src.addEventListener('ended', () => {
        if (this.current === src) this.current = null
        resolve()
      })
      src.start()
    })
  }
}
