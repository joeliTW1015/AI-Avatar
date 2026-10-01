/** Samples (16 kHz) per request: 128 ms, four Silero windows */
const BLOCK = 2048
/** Consecutive failures before the stream reports itself down (the caller falls back) */
const MAX_FAILS = 3
/** While down, try again this often (ms) */
const RETRY_MS = 5000

/**
 * Streams the microphone to Silero VAD in the STT service (via main) and hands back speech
 * probabilities, one per 32 ms window. Audio is downsampled to 16 kHz here and sent in 128 ms
 * blocks, one request at a time; if the service doesn't answer the stream marks itself down and
 * retries every few seconds.
 */
export class SileroStream {
  private buf = new Int16Array(BLOCK)
  private n = 0
  private queue: Int16Array[] = []
  private busy = false
  private fails = 0
  private downSince = 0
  private probs: number[] = []
  /** Fractional read position for resampling */
  private phase = 0

  get ok(): boolean {
    return this.fails < MAX_FAILS
  }

  /** Add one frame of microphone audio. */
  push(frame: Float32Array, sampleRate: number): void {
    if (!this.ok && performance.now() - this.downSince < RETRY_MS) return
    // Box-filter downsampling to 16 kHz (fine for a VAD).
    const step = sampleRate / 16000
    let pos = this.phase
    while (pos + step <= frame.length) {
      let s = 0
      const a = Math.floor(pos)
      const b = Math.floor(pos + step)
      for (let i = a; i < b; i++) s += frame[i]
      const v = s / Math.max(1, b - a)
      this.buf[this.n++] = Math.max(-32768, Math.min(32767, v * 32768))
      if (this.n === BLOCK) {
        this.queue.push(this.buf)
        this.buf = new Int16Array(BLOCK)
        this.n = 0
      }
      pos += step
    }
    this.phase = pos - frame.length
    void this.pump()
  }

  /** Probabilities received since the last call (oldest first). */
  take(): number[] {
    const out = this.probs
    this.probs = []
    return out
  }

  private async pump(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      while (this.queue.length) {
        // Behind (slow service)? Drop all but the newest block: stale probabilities are useless.
        if (this.queue.length > 2) this.queue.splice(0, this.queue.length - 1)
        const block = this.queue.shift()!
        const p = await window.api.vadProbs(block.buffer as ArrayBuffer)
        if (p) {
          this.fails = 0
          this.probs.push(...p)
        } else if (++this.fails >= MAX_FAILS) {
          this.downSince = performance.now()
          this.queue = []
          break
        }
      }
    } finally {
      this.busy = false
    }
  }
}
