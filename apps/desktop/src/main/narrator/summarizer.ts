import { query, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { meterResult } from '../claude/helperUsage'
import type { AppSettings, AvatarMotion, Emotion, Lang } from '../../shared/types'
import { othersBlock, type Character } from '../character'
import { cliOptions } from '../claude/cliPath'
import { helperEffort } from '../claude/helper'
import { GeminiChat, geminiActive } from '../llm'

/** One sentence the avatar says, with its own emotion. */
export interface Segment {
  speech: string
  subtitle?: string
  emotion: Emotion
}

/** What the model wrote for one moment: one or more sentences and an optional gesture. */
export interface Line {
  segments: Segment[]
  motion: AvatarMotion
  /** Something about the user she decided to keep long-term (only when the event asked) */
  remember?: string
}

const EMOTIONS: Emotion[] = [
  'neutral',
  'happy',
  'pensive',
  'uneasy',
  'sad',
  'surprised',
  'relaxed',
  'angry'
]
const MOTIONS: AvatarMotion[] = ['none', 'nod', 'bow', 'greeting', 'peaceSign']
/**
 * Restart the helper session this often. Every event already carries the latest exchanges
 * (memory.recentBlock), so older reports in the context only cost tokens.
 */
const MAX_TURNS_PER_SESSION = 8
const TIMEOUT_MS = 12_000
const GEMINI_TIMEOUT_MS = 15_000

const LANG_NAMES: Record<Lang, string> = {
  en: 'English',
  zh: 'Traditional Chinese (Taiwan usage, never Simplified)'
}

const unit = (lang: Lang, n: number): string => (lang === 'en' ? `${n} words` : `${n} characters`)

/** Whether the narrator should produce a separate subtitle line. */
export function wantsSubtitle(s: AppSettings): boolean {
  return s.voice.subtitleLang !== 'off' && s.voice.subtitleLang !== s.voice.speechLang
}

export function buildSystemPrompt(ch: Character, s: AppSettings, memory = ''): string {
  const v = s.voice
  const sub = wantsSubtitle(s) ? (v.subtitleLang as Lang) : null
  const lineFields = [
    '"speech":"..."',
    ...(sub ? ['"subtitle":"..."'] : []),
    `"emotion":"${EMOTIONS.join('|')}"`
  ]
  const vars: Record<string, string> = {
    name: ch.config.name,
    persona: [ch.persona.trim(), othersBlock(ch)].filter(Boolean).join('\n\n'),
    speechLang: LANG_NAMES[v.speechLang],
    subtitleLang: sub ? LANG_NAMES[sub] : '',
    maxSpeech: unit(v.speechLang, s.narrator.maxSpeech),
    maxSubtitle: sub ? unit(sub, s.narrator.maxSubtitle) : '',
    subtitleRule: sub
      ? `each line's "subtitle" is a faithful ${LANG_NAMES[sub]} translation of its speech; all subtitles together at most ${unit(sub, s.narrator.maxSubtitle)}`
      : 'no "subtitle" field is needed',
    format: `{"lines":[{${lineFields.join(',')}}],"motion":"${MOTIONS.join('|')}"}`
  }
  vars.memory = memory
  const out = s.narrator.promptTemplate.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m)
  // Custom templates from before memory existed have no placeholder: append the block.
  return memory && !s.narrator.promptTemplate.includes('{{memory}}') ? `${out}\n\n${memory}` : out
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
  /** The Gemini path (Settings → Services): API calls in JSON mode, no process to keep warm. */
  private gemini: GeminiChat

  constructor(
    private ch: Character,
    private settings: () => AppSettings,
    /** What the character remembers about the user, for the system prompt */
    private memory: () => string = () => ''
  ) {
    this.gemini = new GeminiChat(
      () => buildSystemPrompt(this.ch, this.settings(), this.memory()),
      'narrator',
      MAX_TURNS_PER_SESSION,
      { json: true, timeoutMs: GEMINI_TIMEOUT_MS }
    )
  }

  summarize(event: string): Promise<Line | null> {
    const run = this.chain.then(() => (geminiActive() ? this.askGemini(event) : this.ask(event)))
    this.chain = run.catch(() => null)
    return run
  }

  /** Start the helper process ahead of the first turn so the first summary isn't slow. */
  prewarm(): void {
    if (!geminiActive()) this.ensure()
  }

  close(): void {
    this.gemini.reset()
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
        ...cliOptions(),
        model: this.settings().narrator.model,
        ...helperEffort(this.settings().narrator.model),
        systemPrompt: buildSystemPrompt(this.ch, this.settings(), this.memory()),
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
            meterResult('narrator', q, m, this.settings().narrator.model)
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

  private async askGemini(event: string): Promise<Line | null> {
    if (this.q) this.close()
    const t0 = Date.now()
    const first = await this.gemini.ask(event)
    const line = first ? parseLine(first, this.settings()) : null
    if (line || !first) {
      if (!line) console.warn(`[narrator] no Gemini reply after ${Date.now() - t0}ms`)
      return line
    }
    // Valid JSON in the wrong shape: one correction, as with Claude.
    const again = await this.gemini.ask(
      'Wrong format. Follow the rules and output one line of JSON only.'
    )
    const fixed = again ? parseLine(again, this.settings()) : null
    if (!fixed) console.warn('[narrator] no usable Gemini line:', first)
    return fixed
  }

  private async ask(event: string): Promise<Line | null> {
    const line = await this.askOnce(event)
    if (line || !this.q) return line
    // Usually the model slipped out of JSON; one short correction brings it back.
    return this.askOnce('Wrong format. Follow the rules and output one line of JSON only.')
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

type RawSegment = { speech?: unknown; subtitle?: unknown; emotion?: unknown }

/**
 * Parse `{"lines":[{speech, subtitle, emotion}…], "motion"}` (or the older single
 * `{speech, subtitle, emotion, motion}`). Sentences beyond the length limit are dropped whole.
 */
export function parseLine(text: string, s: AppSettings): Line | null {
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  let obj: RawSegment & { lines?: unknown; motion?: unknown; remember?: unknown }
  try {
    obj = JSON.parse(match[0])
  } catch {
    return null
  }
  const raw: RawSegment[] = Array.isArray(obj.lines) ? (obj.lines as RawSegment[]) : [obj]
  const lang = s.voice.speechLang
  const subs = wantsSubtitle(s)
  const words = (t: string): number =>
    lang === 'en' ? t.split(/\s+/).filter(Boolean).length : [...t].length
  const segments: Segment[] = []
  let used = 0
  for (const r of raw) {
    const speech = typeof r.speech === 'string' ? r.speech.trim() : ''
    if (!speech) continue
    const room = s.narrator.maxSpeech * 1.2 - used
    if (segments.length && words(speech) > room) break
    const clamped = clampText(speech, lang, Math.max(room, 4))
    used += words(clamped)
    const sub = subs && typeof r.subtitle === 'string' ? r.subtitle.trim() : ''
    segments.push({
      speech: clamped,
      subtitle: sub
        ? clampText(sub, s.voice.subtitleLang as Lang, s.narrator.maxSubtitle)
        : undefined,
      emotion: EMOTIONS.includes(r.emotion as Emotion) ? (r.emotion as Emotion) : 'neutral'
    })
  }
  if (!segments.length) return null
  const motion = MOTIONS.includes(obj.motion as AvatarMotion)
    ? (obj.motion as AvatarMotion)
    : 'none'
  const remember =
    typeof obj.remember === 'string' && obj.remember.trim() ? obj.remember.trim() : undefined
  return { segments, motion, remember }
}

/**
 * Keep whole leading sentences (or, failing that, clauses) within the limit — words for English,
 * characters otherwise. The model often overshoots the length rule.
 */
export function clampText(text: string, lang: Lang, limit: number): string {
  const en = lang === 'en'
  const len = (t: string): number => (en ? t.split(/\s+/).filter(Boolean).length : [...t].length)
  // Slight overshoots are fine; cutting the last sentence sounds like she stopped mid-thought.
  if (len(text) <= limit * 1.2) return text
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
