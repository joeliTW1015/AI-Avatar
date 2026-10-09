import { isAbsolute, join } from 'node:path'
import type { AppSettings, TtsLang } from '../../shared/types'
import type { Character } from '../character'

/** Base models, relative to the GPT-SoVITS checkout (the server's working directory). */
const BASE_GPT = 'GPT_SoVITS/pretrained_models/s1v3.ckpt'
const BASE_SOVITS = 'GPT_SoVITS/pretrained_models/v2Pro/s2Gv2ProPlus.pth'

/**
 * Splitting short lines at every punctuation mark makes GPT-SoVITS pad fragments (". Hello."),
 * so short lines stay whole, or (when streaming) split only at sentence ends: cut4 for English
 * periods, cut3 for "。".
 */
function splitMethod(
  text: string,
  lang: TtsLang,
  streaming: boolean
): 'cut0' | 'cut3' | 'cut4' | 'cut5' {
  const size = lang === 'en' ? text.split(/\s+/).filter(Boolean).length : [...text].length
  if (size > (lang === 'en' ? 25 : 40)) return 'cut5'
  return streaming ? (lang === 'en' ? 'cut4' : 'cut3') : 'cut0'
}

/**
 * GPT-SoVITS streaming mode 1 returns each sentence as soon as it is synthesized. Measured on
 * Chloe it keeps one-shot quality (sim 0.862 vs 0.860, flatness 0.0185 vs 0.0172), while the
 * token-level modes 2/3 drop intelligibility to ~80%.
 */
const STREAMING_MODE = 1

/**
 * Client for GPT-SoVITS `api_v2.py` (POST /tts). Returns WAV bytes, or null when voice is off
 * or the server is unavailable, so the avatar falls back to subtitles only.
 */
/** Cache key of a line: lines spoken at their own speed are kept apart from the usual ones */
const cacheKey = (text: string, speed?: number): string =>
  speed === undefined ? text : `${speed}\u0000${text}`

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

  async synthesize(
    text: string,
    cacheable = false,
    lang?: TtsLang,
    speed?: number
  ): Promise<ArrayBuffer | null> {
    if (!this.enabled || !text.trim()) return null
    const cached = lang ? undefined : this.cache.get(cacheKey(text, speed))
    if (cached) return cached.slice(0)
    this.live++
    try {
      return await this.request(text, cacheable && !lang, lang, speed)
    } finally {
      this.live--
    }
  }

  /** Cached audio for a line, if any (cached lines play whole, without streaming). */
  cached(text: string, speed?: number): ArrayBuffer | null {
    return this.cache.get(cacheKey(text, speed))?.slice(0) ?? null
  }

  /**
   * Synthesize with GPT-SoVITS streaming: PCM reaches `onChunk` sentence by sentence (in
   * ≥0.25 s pieces) while the rest is still being generated. Resolves true when the line finished, false when the server
   * failed before any audio (the caller falls back to subtitles). `stale()` aborts early.
   */
  async synthesizeStream(
    text: string,
    onChunk: (pcm: ArrayBuffer, sampleRate: number) => void,
    stale: () => boolean,
    cacheable = false,
    /** Speak in this language instead of the voice setting */
    lang?: TtsLang,
    /** Speaking speed instead of the voice setting's */
    speed?: number
  ): Promise<boolean> {
    if (!this.enabled || !text.trim() || !(await this.loadWeights())) return false
    this.live++
    const gen = this.generation
    const parts: Buffer[] = []
    let sampleRate = 0
    let sent = false
    try {
      const res = await this.post(text, STREAMING_MODE, 60_000, lang, speed)
      if (!res.ok || !res.body)
        throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
      const reader = res.body.getReader()
      let head = Buffer.alloc(0)
      let pending = Buffer.alloc(0)
      const flush = (all: boolean): void => {
        const min = all ? 2 : Math.round(sampleRate * 0.25) * 2
        if (pending.length < min) return
        const len = pending.length - (pending.length % 2)
        const out = pending.subarray(0, len)
        pending = pending.subarray(len)
        parts.push(Buffer.from(out))
        onChunk(
          out.buffer.slice(out.byteOffset, out.byteOffset + out.length) as ArrayBuffer,
          sampleRate
        )
        sent = true
      }
      for (;;) {
        const { done, value } = await reader.read()
        if (stale()) {
          await reader.cancel()
          return sent
        }
        if (done) break
        let data = Buffer.from(value)
        // The first 44 bytes are an empty WAV header carrying the sample rate.
        if (!sampleRate) {
          head = Buffer.concat([head, data])
          if (head.length < 44) continue
          sampleRate = head.readUInt32LE(24)
          data = head.subarray(44)
        }
        pending = Buffer.concat([pending, data])
        flush(false)
      }
      flush(true)
      if (!sent) throw new Error('empty audio')
      if (cacheable && gen === this.generation)
        this.cache.set(cacheKey(text, speed), toWav(Buffer.concat(parts), sampleRate))
      this.report(true, 'GPT-SoVITS online')
      return true
    } catch (err) {
      this.report(false, `GPT-SoVITS unavailable: ${(err as Error).message}`)
      return sent
    } finally {
      this.live--
    }
  }

  private post(
    raw: string,
    streamingMode: number,
    timeoutMs: number,
    langOverride?: TtsLang,
    speed?: number
  ): Promise<Response> {
    const v = this.ch.config.voice
    const s = this.settings().voice
    const lang = langOverride ?? s.speechLang
    const text = speakable(raw, lang)
    const refAudio = isAbsolute(v.refAudio) ? v.refAudio : join(this.ch.dir, v.refAudio)
    return fetch(`${s.endpoint.replace(/\/$/, '')}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text,
        text_lang: lang,
        ref_audio_path: refAudio,
        prompt_text: v.promptText,
        prompt_lang: v.promptLang,
        text_split_method: splitMethod(text, lang, streamingMode > 0),
        batch_size: 1,
        media_type: 'wav',
        streaming_mode: streamingMode,
        speed_factor: (speed ?? s.speedFactor) * (v.speed ?? 1)
      }),
      signal: AbortSignal.timeout(timeoutMs)
    })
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

  private async request(
    text: string,
    cacheable: boolean,
    lang?: TtsLang,
    speed?: number
  ): Promise<ArrayBuffer | null> {
    if (!this.enabled || !(await this.loadWeights())) return null
    const gen = this.generation
    try {
      const res = await this.post(text, 0, 20_000, lang, speed)
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
      const buf = await res.arrayBuffer()
      if (cacheable && gen === this.generation) this.cache.set(cacheKey(text, speed), buf.slice(0))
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

/** Wrap 16-bit mono PCM in a WAV header. */
function toWav(pcm: Buffer, sampleRate: number): ArrayBuffer {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + pcm.length, 4)
  h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(sampleRate, 24)
  h.writeUInt32LE(sampleRate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(pcm.length, 40)
  const out = Buffer.concat([h, pcm])
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.length) as ArrayBuffer
}

const ONES =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' '
  )
const TENS = ' ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')

/** 0–999,999 in words ("fifty-three", "two hundred and five") */
function numberWords(n: number): string {
  if (n < 20) return ONES[n]
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '')
  if (n < 1000)
    return `${ONES[Math.floor(n / 100)]} hundred` + (n % 100 ? ` and ${numberWords(n % 100)}` : '')
  return (
    `${numberWords(Math.floor(n / 1000))} thousand` + (n % 1000 ? ` ${numberWords(n % 1000)}` : '')
  )
}

/**
 * Digits as words. GPT-SoVITS's English front end garbles them: "2:53 AM" came out as
 * "to fifty-fria, I am". Times, percentages, degrees, years, decimals and plain numbers.
 */
function spellNumbers(text: string): string {
  const ampm = (m?: string): string => (!m ? '' : /^a/i.test(m) ? ' ay em' : ' pee em')
  return (
    text
      // "a.m." → "am" (keeping a sentence's full stop), then times and hours with am/pm
      .replace(/\b([aApP])\.[mM]\.(\s+[A-Z]|$)?/g, (_, p, next) => `${p}m${next ? `.${next}` : ''}`)
      .replace(/\b(\d{1,2}):(\d{2})(?:\s*([ap])m\b)?/gi, (_, h, m, p) => {
        const min = Number(m)
        const mm =
          min === 0 ? (p ? '' : " o'clock") : min < 10 ? ` oh ${ONES[min]}` : ` ${numberWords(min)}`
        return numberWords(Number(h)) + mm + ampm(p)
      })
      .replace(/\b(\d{1,2})\s*([ap])m\b/gi, (_, h, p) => numberWords(Number(h)) + ampm(p))
      // Model numbers: "RK800" → "R K eight hundred"
      .replace(
        /\b([A-Z]{1,3})(\d{2,4})\b/g,
        (_, l, d) => `${[...l].join(' ')} ${numberWords(Number(d))}`
      )
      .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 percent')
      .replace(
        /(\d+(?:\.\d+)?)\s*°\s*([CF])\b/g,
        (_, n, u) => `${n} degrees ${u === 'C' ? 'Celsius' : 'Fahrenheit'}`
      )
      .replace(/(\d+(?:\.\d+)?)\s*°/g, '$1 degrees')
      .replace(/\b(1[1-9]|20)(\d{2})\b(?![.,]\d)/g, (_, a, b) =>
        // Years: "twenty twenty-six", "nineteen oh five", "two thousand"
        b === '00'
          ? numberWords(Number(a + b))
          : `${numberWords(Number(a))} ${Number(b) < 10 ? `oh ${ONES[Number(b)]}` : numberWords(Number(b))}`
      )
      .replace(/\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\b/g, (_, int, dec) => {
        const n = Number(int.replace(/,/g, ''))
        if (n >= 1_000_000) return _
        const head = numberWords(n)
        return dec ? `${head} point ${[...dec].map((d) => ONES[Number(d)]).join(' ')}` : head
      })
  )
}

/**
 * GPT-SoVITS's text front end drops dashes and ellipses, so "here—did you" runs together with no
 * pause. Turn them into the commas and full stops it does pause on (the subtitle keeps the original).
 * Numbers are spelled out (it misreads digits).
 */
export function speakable(text: string, lang: TtsLang): string {
  if (lang !== 'en')
    return text
      .replace(/[—–]+/g, '，')
      .replace(/…+|\.{3,}/g, '。')
      .trim()
  return spellNumbers(text)
    .replace(/\s*(?:…|\.{3,})\s*(?=\S)/g, '. ')
    .replace(/\s*(?:…|\.{3,})\s*$/g, '.')
    .replace(/\s*[—–]+\s*/g, ', ')
    .replace(/\s+-{2,}\s+/g, ', ')
    .replace(/\s*[;:]\s+/g, ', ')
    .replace(/([,.!?])(?=[A-Za-z])/g, '$1 ')
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/,$/, '.')
}
