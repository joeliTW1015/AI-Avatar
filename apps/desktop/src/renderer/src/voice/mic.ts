import { frameOf, type VadFrame } from './vad'

const FRAME = 2048

/**
 * The microphone as a stream of frames: calls `onFrame(frame, dt)` (level and voicing) for every ~43 ms of audio and
 * keeps a short pre-roll, so an utterance can include the moment just before speech was
 * detected. (ScriptProcessorNode: deprecated but simple, and the page's CSP rules out a
 * blob-loaded AudioWorklet.)
 */
export class Mic {
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private proc: ScriptProcessorNode | null = null
  private preRoll: Float32Array[] = []
  private take: Float32Array[] | null = null
  sampleRate = 48000

  constructor(
    private onFrame: (frame: VadFrame, dt: number, samples: Float32Array) => void,
    private preRollS = 0.4
  ) {}

  get running(): boolean {
    return this.ctx !== null
  }

  async start(): Promise<void> {
    if (this.ctx) return
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    })
    const ctx = new AudioContext()
    this.ctx = ctx
    // Started without a click (window hand-over): make sure the graph actually runs.
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {})
    this.sampleRate = ctx.sampleRate
    const src = ctx.createMediaStreamSource(this.stream)
    const proc = ctx.createScriptProcessor(FRAME, 1, 1)
    const keep = Math.ceil((this.preRollS * ctx.sampleRate) / FRAME)
    proc.onaudioprocess = (e) => {
      const data = new Float32Array(e.inputBuffer.getChannelData(0))
      this.preRoll.push(data)
      if (this.preRoll.length > keep) this.preRoll.shift()
      this.take?.push(data)
      this.onFrame(frameOf(data, ctx.sampleRate), FRAME / ctx.sampleRate, data)
    }
    src.connect(proc)
    // A processor only runs while connected to the output; it writes silence.
    proc.connect(ctx.destination)
    this.proc = proc
  }

  stop(): void {
    this.proc?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    void this.ctx?.close()
    this.ctx = null
    this.stream = null
    this.proc = null
    this.take = null
    this.preRoll = []
  }

  /** Start recording an utterance, including up to `back` seconds of the pre-roll. */
  begin(back = this.preRollS): void {
    const n = Math.ceil((back * this.sampleRate) / FRAME)
    this.take = this.preRoll.slice(-Math.max(1, n))
  }

  /** The utterance so far (empty when none is being recorded); recording goes on. */
  peek(): Float32Array {
    return this.join(this.take ?? [])
  }

  /** Finish the utterance; returns its samples (empty if none). */
  end(): Float32Array {
    const parts = this.take ?? []
    this.take = null
    return this.join(parts)
  }

  private join(parts: Float32Array[]): Float32Array {
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let o = 0
    for (const p of parts) {
      out.set(p, o)
      o += p.length
    }
    return out
  }
}

/** 16-bit mono WAV (what the STT service accepts). */
export function toWav(samples: Float32Array, rate: number): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples.length * 2)
  const v = new DataView(buf)
  const str = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i))
  }
  str(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++)
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true)
  return buf
}
