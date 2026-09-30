import { query, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AppSettings, AvatarMotion, Emotion, Lang } from '../../shared/types'
import type { Character } from '../character'

export interface Line {
  speech: string
  subtitle?: string
  emotion: Emotion
  motion: AvatarMotion
}

const EMOTIONS: Emotion[] = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'relaxed', 'thinking']
const MOTIONS: AvatarMotion[] = ['none', 'greeting', 'peaceSign', 'modelPose']
/** Restart the helper session periodically so its context stays small. */
const MAX_TURNS_PER_SESSION = 30
const TIMEOUT_MS = 12_000

const LANG_NAMES: Record<Lang, string> = {
  en: '英文',
  zh: '繁體中文（台灣用語，絕不使用簡體字）',
  ja: '日文'
}

const unit = (lang: Lang, n: number): string => (lang === 'en' ? `${n} 個英文單字` : `${n} 字`)

/** Whether the narrator should produce a separate subtitle line. */
export function wantsSubtitle(s: AppSettings): boolean {
  return s.voice.subtitleLang !== 'off' && s.voice.subtitleLang !== s.voice.speechLang
}

export function buildSystemPrompt(ch: Character, s: AppSettings): string {
  const v = s.voice
  const sub = wantsSubtitle(s) ? (v.subtitleLang as Lang) : null
  const fields = [
    '"speech":"..."',
    ...(sub ? ['"subtitle":"..."'] : []),
    `"emotion":"${EMOTIONS.join('|')}"`,
    `"motion":"${MOTIONS.join('|')}"`
  ]
  const vars: Record<string, string> = {
    name: ch.config.name,
    persona: ch.persona.trim(),
    speechLang: LANG_NAMES[v.speechLang],
    subtitleLang: sub ? LANG_NAMES[sub] : '',
    maxSpeech: unit(v.speechLang, s.narrator.maxSpeech),
    maxSubtitle: sub ? unit(sub, s.narrator.maxSubtitle) : '',
    subtitleRule: sub
      ? `subtitle 是 speech 的${LANG_NAMES[sub]}翻譯，意思一致，${unit(sub, s.narrator.maxSubtitle)}以內`
      : '不需要 subtitle 欄位',
    format: `{${fields.join(',')}}`
  }
  return s.narrator.promptTemplate.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m)
}

/**
 * Turns a finished Claude Code turn into one short in-character line using a small model.
 * Keeps one warm helper process (streaming input) because spawning per call costs seconds.
 */
export class Summarizer {
  private q: Query | null = null
  private push: ((m: SDKUserMessage) => void) | null = null
  private backlog: SDKUserMessage[] = []
  private turns = 0
  private waiting: ((text: string | null) => void) | null = null
  /** Each turn produces an assistant frame and then a result frame; answer from the first only. */
  private answered = false
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private ch: Character,
    private settings: () => AppSettings
  ) {}

  summarize(event: string): Promise<Line | null> {
    const run = this.chain.then(() => this.ask(event))
    this.chain = run.catch(() => null)
    return run
  }

  /** Start the helper process ahead of the first turn so the first summary isn't slow. */
  prewarm(): void {
    this.ensure()
  }

  close(): void {
    this.q?.close()
    this.q = null
    this.push = null
    this.backlog = []
  }

  private ensure(): void {
    if (this.q && this.turns < MAX_TURNS_PER_SESSION) return
    this.close()
    this.turns = 0
    const input: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          const m = this.backlog.shift()
          if (m) return Promise.resolve({ value: m, done: false })
          return new Promise((resolve) => (this.push = (v) => resolve({ value: v, done: false })))
        }
      })
    }
    const q = query({
      prompt: input,
      options: {
        model: this.settings().narrator.model,
        systemPrompt: buildSystemPrompt(this.ch, this.settings()),
        tools: [],
        settingSources: [],
        persistSession: false,
        thinking: { type: 'disabled' },
        stderr: (d) => console.error('[narrator:cli]', d.trimEnd())
      }
    })
    this.q = q
    void (async () => {
      try {
        for await (const m of q) {
          // The assistant frame lands well before the result frame; answer from it.
          if (m.type === 'assistant' && !m.parent_tool_use_id) {
            const text = m.message.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
            if (text && !this.answered) {
              this.answered = true
              this.resolveWaiting(text)
            }
          } else if (m.type === 'result') {
            if (!this.answered) this.resolveWaiting(m.subtype === 'success' ? m.result : null)
            this.answered = false
          }
        }
      } catch (err) {
        console.error('[narrator] summarizer session ended:', err)
      } finally {
        if (this.q === q) this.close()
        this.resolveWaiting(null)
      }
    })()
  }

  private resolveWaiting(text: string | null): void {
    const w = this.waiting
    this.waiting = null
    w?.(text)
  }

  private async ask(event: string): Promise<Line | null> {
    const line = await this.askOnce(event)
    if (line || !this.q) return line
    // Usually the model slipped out of JSON; one short correction brings it back.
    return this.askOnce('格式不對。請依照規則，只輸出一行 JSON。')
  }

  private async askOnce(event: string): Promise<Line | null> {
    this.ensure()
    this.turns++
    const reply = new Promise<string | null>((resolve) => {
      this.waiting = resolve
      setTimeout(() => {
        if (this.waiting !== resolve) return
        // A late reply would be mistaken for the next answer; start fresh instead.
        this.resolveWaiting(null)
        this.close()
      }, TIMEOUT_MS)
    })
    const msg: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content: event },
      parent_tool_use_id: null
    }
    if (this.push) {
      const p = this.push
      this.push = null
      p(msg)
    } else {
      this.backlog.push(msg)
    }
    const t0 = Date.now()
    const text = await reply
    const line = text ? parseLine(text, this.settings()) : null
    if (!line) console.warn(`[narrator] no usable line after ${Date.now() - t0}ms:`, text)
    return line
  }
}

export function parseLine(text: string, s: AppSettings): Line | null {
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const obj = JSON.parse(match[0]) as Partial<Record<keyof Line, string>>
    if (!obj.speech?.trim()) return null
    const sub = wantsSubtitle(s) ? obj.subtitle?.trim() : undefined
    return {
      speech: clampText(obj.speech.trim(), s.voice.speechLang, s.narrator.maxSpeech),
      subtitle: sub
        ? clampText(sub, s.voice.subtitleLang as Lang, s.narrator.maxSubtitle)
        : undefined,
      emotion: EMOTIONS.includes(obj.emotion as Emotion) ? (obj.emotion as Emotion) : 'neutral',
      motion: MOTIONS.includes(obj.motion as AvatarMotion) ? (obj.motion as AvatarMotion) : 'none'
    }
  } catch {
    return null
  }
}

/**
 * Keep whole leading sentences (or, failing that, clauses) within the limit — words for English,
 * characters otherwise. The model often overshoots the length rule.
 */
export function clampText(text: string, lang: Lang, limit: number): string {
  const en = lang === 'en'
  const len = (t: string): number => (en ? t.split(/\s+/).filter(Boolean).length : [...t].length)
  if (len(text) <= limit) return text
  const take = (parts: string[]): string => {
    let out = ''
    for (const p of parts) {
      if (out && len(out + p) > limit) break
      out += p
    }
    return out.trim()
  }
  const bySentence = take(text.match(/[^。！？!?.]+[。！？!?.]*\s*/g) ?? [text])
  if (len(bySentence) <= limit) return bySentence
  const byClause = take(bySentence.match(/[^，、；,;]+[，、；,;]*\s*/g) ?? [bySentence])
  return byClause.replace(/[，、；,;]$/, '') + (en ? '.' : '。')
}
