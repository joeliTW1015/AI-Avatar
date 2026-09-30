import { isAbsolute, join } from 'node:path'
import type { AppSettings, Lang } from '../../shared/types'
import type { Character } from '../character'

/** Base models, relative to the GPT-SoVITS checkout (the server's working directory). */
const BASE_GPT = 'GPT_SoVITS/pretrained_models/s1v3.ckpt'
const BASE_SOVITS = 'GPT_SoVITS/pretrained_models/v2Pro/s2Gv2ProPlus.pth'

/** Splitting short lines makes GPT-SoVITS pad fragments (". Hello."), so only split long ones. */
function splitMethod(text: string, lang: Lang): 'cut0' | 'cut5' {
  const size = lang === 'en' ? text.split(/\s+/).filter(Boolean).length : [...text].length
  return size <= (lang === 'en' ? 25 : 40) ? 'cut0' : 'cut5'
}

/**
 * Client for GPT-SoVITS `api_v2.py` (POST /tts). Returns WAV bytes, or null when voice is off
 * or the server is unavailable, so the avatar falls back to subtitles only.
 */
export class GptSovitsTts {
  private cache = new Map<string, ArrayBuffer>()
  private lastOk: boolean | null = null
  /** Live (user-facing) requests in flight; warmup waits for these to finish. */
  private live = 0
  /** Bumped whenever cached audio becomes stale, which also stops a running warmup. */
  private generation = 0
  /** Model weights on the server are global; load this character's before its first line. */
  private weights: Promise<boolean> | null = null

  constructor(
    private ch: Character,
    private settings: () => AppSettings,
    private onStatus: (ok: boolean, detail: string) => void
  ) {}

  get enabled(): boolean {
    return this.ch.config.voice.engine === 'gpt-sovits' && this.settings().voice.enabled
  }

  /** Voice settings changed: cached clips no longer match. */
  clearCache(): void {
    this.cache.clear()
    this.generation++
    this.lastOk = null
    this.weights = null
  }

  /**
   * Pre-synthesize canned lines so they play instantly; this also absorbs the server's slow
   * first request. Yields to live lines, and stops at the first failure (server down or no
   * reference clip) or when the cache is invalidated.
   */
  async warmup(lines: string[]): Promise<void> {
    const gen = this.generation
    for (const text of new Set(lines)) {
      while (this.live > 0) await new Promise((r) => setTimeout(r, 200))
      if (gen !== this.generation || !this.enabled) return
      if (this.cache.has(text)) continue
      if (!(await this.request(text, true))) return
    }
  }

  async synthesize(text: string, cacheable = false): Promise<ArrayBuffer | null> {
    if (!this.enabled || !text.trim()) return null
    const cached = this.cache.get(text)
    if (cached) return cached.slice(0)
    this.live++
    try {
      return await this.request(text, cacheable)
    } finally {
      this.live--
    }
  }

  private loadWeights(): Promise<boolean> {
    if (!this.weights) {
      const v = this.ch.config.voice
      const abs = (p: string | undefined, base: string): string =>
        p ? (isAbsolute(p) ? p : join(this.ch.dir, p)) : base
      const endpoint = this.settings().voice.endpoint.replace(/\/$/, '')
      const set = async (kind: 'gpt' | 'sovits', path: string): Promise<void> => {
        const url = `${endpoint}/set_${kind}_weights?weights_path=${encodeURIComponent(path)}`
        const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
        if (!res.ok) throw new Error(`set_${kind}_weights: HTTP ${res.status} ${await res.text()}`)
      }
      this.weights = (async () => {
        try {
          await set('gpt', abs(v.gptWeights, BASE_GPT))
          await set('sovits', abs(v.sovitsWeights, BASE_SOVITS))
          return true
        } catch (err) {
          this.report(false, `GPT-SoVITS unavailable: ${(err as Error).message}`)
          this.weights = null // retry on the next line
          return false
        }
      })()
    }
    return this.weights
  }

  private async request(text: string, cacheable: boolean): Promise<ArrayBuffer | null> {
    if (!this.enabled || !(await this.loadWeights())) return null
    const gen = this.generation
    const v = this.ch.config.voice
    const s = this.settings().voice
    const refAudio = isAbsolute(v.refAudio) ? v.refAudio : join(this.ch.dir, v.refAudio)
    try {
      const res = await fetch(`${s.endpoint.replace(/\/$/, '')}/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text,
          text_lang: s.speechLang,
          ref_audio_path: refAudio,
          prompt_text: v.promptText,
          prompt_lang: v.promptLang,
          text_split_method: splitMethod(text, s.speechLang),
          batch_size: 1,
          media_type: 'wav',
          streaming_mode: false,
          speed_factor: s.speedFactor
        }),
        signal: AbortSignal.timeout(20_000)
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
      const buf = await res.arrayBuffer()
      if (cacheable && gen === this.generation) this.cache.set(text, buf.slice(0))
      this.report(true, 'GPT-SoVITS online')
      return buf
    } catch (err) {
      this.report(false, `GPT-SoVITS unavailable: ${(err as Error).message}`)
      return null
    }
  }

  private report(ok: boolean, detail: string): void {
    if (ok === this.lastOk) return
    this.lastOk = ok
    this.onStatus(ok, detail)
  }
}
