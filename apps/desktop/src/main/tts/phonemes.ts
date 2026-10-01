import type { AppSettings, SpeechTrack } from '../../shared/types'

/** A chunk waits at most this long for its phonemes before it plays without them. */
const TIMEOUT_MS = 300
/** Audio from the previous chunk sent along as context (seconds) */
const CONTEXT_S = 0.4

/**
 * Phoneme lip sync: asks the local speech service (services/stt/server.py, /phonemes) where
 * each phoneme starts and how the pitch moves. Any failure returns null and the renderer falls
 * back to the spectrum lip sync, so speech never waits on this.
 */
export class PhonemeAnalyzer {
  private cache = new WeakMap<ArrayBuffer, SpeechTrack | null>()

  constructor(private settings: () => AppSettings) {}

  /** The recognizer is English-only; other speech languages keep the spectrum lip sync. */
  get enabled(): boolean {
    const v = this.settings().voice
    return v.lipSync === 'phonemes' && v.speechLang === 'en'
  }

  /** Analyze 16-bit mono PCM; `context` is earlier audio of the same line (not reported). */
  async analyze(
    pcm: ArrayBuffer,
    sampleRate: number,
    context?: ArrayBuffer
  ): Promise<SpeechTrack | null> {
    if (!this.enabled || !pcm.byteLength) return null
    const ctxBytes = context?.byteLength ?? 0
    const body = new Uint8Array(ctxBytes + pcm.byteLength)
    if (context) body.set(new Uint8Array(context), 0)
    body.set(new Uint8Array(pcm), ctxBytes)
    const base = this.settings().dictation.endpoint.replace(/\/$/, '')
    const ctx = (ctxBytes / 2 / sampleRate).toFixed(3)
    try {
      const res = await fetch(`${base}/phonemes?sr=${sampleRate}&ctx=${ctx}`, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      if (!res.ok) return null
      const { phones, f0 } = (await res.json()) as SpeechTrack
      return { phones: phones ?? [], f0: f0 ?? [] }
    } catch {
      return null
    }
  }

  /** A whole 16-bit mono WAV (cached lines); remembered per buffer. */
  async analyzeWav(wav: ArrayBuffer): Promise<SpeechTrack | null> {
    if (!this.enabled || wav.byteLength <= 44) return null
    if (this.cache.has(wav)) return this.cache.get(wav) ?? null
    const rate = new DataView(wav).getUint32(24, true) || 32000
    const track = await this.analyze(wav.slice(44), rate)
    // Don't remember a failure (the service may just not be up yet).
    if (track) this.cache.set(wav, track)
    return track
  }

  /** Per-line analyzer for streamed chunks: each call sends the previous chunk's tail as context. */
  stream(): (pcm: ArrayBuffer, sampleRate: number) => Promise<SpeechTrack | null> {
    let tail: ArrayBuffer | undefined
    return async (pcm, sampleRate) => {
      const context = tail
      const keep = Math.round(CONTEXT_S * sampleRate) * 2
      tail = pcm.byteLength >= keep ? pcm.slice(pcm.byteLength - keep) : pcm.slice(0)
      return this.analyze(pcm, sampleRate, context)
    }
  }
}
