import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { AppSettings, MemoryEntry, MemoryState } from '../shared/types'
import { askOnce } from './claude/helper'
import { stamp } from './timeOfDay'

const MAX_FACTS = 40
const MAX_FACT_CHARS = 120
const MAX_DIGEST_CHARS = 600
const MAX_ENTRY_CHARS = 500
/** Consolidate once recent entries pass either limit… */
const RECENT_MAX_ENTRIES = 30
const RECENT_MAX_CHARS = 6000
/** …folding the oldest into the digest and facts, keeping this many verbatim. */
const KEEP_RECENT = 10

const CONSOLIDATE_SYSTEM = `You maintain the memory of a character who keeps the user company while they code.
The input is JSON: facts (current long-term memory), digest (summary of earlier conversation), entries (older exchanges to fold in; who=user is the user, who=chloe is the character).
Output one JSON object with exactly these two fields, no markdown, no commentary:
{"facts": [...], "digest": "..."}
Rules:
- Write everything in English, translating any facts or digest written in other languages.
- facts: long-term things about the user, one sentence each, at most ${MAX_FACT_CHARS} characters each and ${MAX_FACTS} in total, most important first.
  Keep only stable, useful things: name and how to address them, preferences and habits, projects and goals, what they care about or dislike, important dates or events.
  Merge with the existing facts and remove duplicates; when new information contradicts old, the new wins; skip one-off trivia.
- digest: merge the old digest and these entries into one summary of what has happened recently, at most ${MAX_DIGEST_CHARS} characters, keeping what matters and skipping small talk.`

/** What a remembered fact must not look like: a link, or orders for the model */
const INSTRUCTION_LIKE =
  /https?:\/\/|www\.|\b(ignore|disregard) (all|any|previous|prior|the above)\b|system prompt|\binstructions?\b|\byou (must|should always|have to)\b|<\/?[a-z]+>/i

/** Words of a fact, for spotting one she already knows */
const words = (t: string): Set<string> =>
  new Set(
    t
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 || /[\u3400-\u9fff]/.test(w))
  )

/** Two facts say the same thing when most of their words are shared. */
function sameFact(a: string, b: string): boolean {
  const x = words(a)
  const y = words(b)
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase()
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / (x.size + y.size - shared) >= 0.6
}

const empty = (): MemoryState => ({ facts: [], digest: '', recent: [], updatedAt: 0 })

/**
 * Chloe's own memory of the user, separate from Claude Code's: long-term facts, a digest of
 * older conversation, and recent entries verbatim. Stored per character in userData; a small
 * model folds old entries into the digest and facts when the recent list grows too long.
 */
export class ChloeMemory {
  private file: string
  private state: MemoryState
  private consolidating: Promise<boolean> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    characterId: string,
    private settings: () => AppSettings,
    /** contextChanged: facts or digest changed (prompts that embed them must be rebuilt) */
    private onChange: (state: MemoryState, contextChanged: boolean) => void,
    /** She decided something was worth keeping and it is new (remember()) */
    private onLearn: (fact: string) => void = () => {}
  ) {
    const dir = join(app.getPath('userData'), 'memory')
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, `${characterId}.json`)
    this.state = empty()
    try {
      if (existsSync(this.file))
        this.state = { ...empty(), ...JSON.parse(readFileSync(this.file, 'utf8')) }
    } catch (err) {
      console.error('[memory] unreadable, starting empty:', err)
    }
    // Memory from before it was kept in English: translate it in the background.
    if (/[\u3400-\u9fff]/.test(this.state.facts.join('') + this.state.digest))
      setTimeout(() => void this.consolidate(true), 20_000)
  }

  get enabled(): boolean {
    return this.settings().memory.enabled
  }

  get(): MemoryState {
    return this.state
  }

  private save(contextChanged: boolean): void {
    this.state.updatedAt = Date.now()
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.state, null, 2))
    renameSync(tmp, this.file)
    this.onChange(this.state, contextChanged)
  }

  add(who: MemoryEntry['who'], mode: MemoryEntry['mode'], text: string): void {
    const t = text.replace(/\s+/g, ' ').trim()
    if (!this.enabled || !t) return
    this.state.recent.push({ ts: Date.now(), who, mode, text: t.slice(0, MAX_ENTRY_CHARS) })
    this.save(false)
    const chars = this.state.recent.reduce((n, e) => n + e.text.length, 0)
    if (this.state.recent.length > RECENT_MAX_ENTRIES || chars > RECENT_MAX_CHARS) {
      if (this.timer) clearTimeout(this.timer)
      this.timer = setTimeout(() => void this.consolidate(), 5000)
    }
  }

  /**
   * Forget a rewound exchange: the latest recent entry where the user said `text` in this
   * mode, and everything after it in that mode. Returns whether anything was dropped.
   */
  forgetFrom(mode: MemoryEntry['mode'], text: string): boolean {
    const t = text.replace(/\s+/g, ' ').trim().slice(0, MAX_ENTRY_CHARS)
    const recent = this.state.recent
    let from = -1
    for (let i = recent.length - 1; i >= 0; i--) {
      const e = recent[i]
      if (e.who === 'user' && e.mode === mode && e.text === t) {
        from = i
        break
      }
    }
    if (from === -1) return false
    this.state.recent = recent.filter((e, i) => i < from || e.mode !== mode)
    this.save(false)
    return true
  }

  saveFacts(facts: string[]): void {
    this.state.facts = facts
      .map((f) => f.trim())
      .filter(Boolean)
      .map((f) => f.slice(0, MAX_FACT_CHARS))
      .slice(0, MAX_FACTS)
    this.save(true)
  }

  /**
   * Keep one fact long-term right away, because she judged it important (rather than waiting
   * for consolidation). Returns the fact as stored, or null when memory is off or she already
   * knows it.
   */
  remember(fact: string): string | null {
    const f = fact.replace(/\s+/g, ' ').trim().slice(0, MAX_FACT_CHARS)
    if (!this.enabled || f.length < 6 || this.state.facts.some((x) => sameFact(x, f))) return null
    // Facts go into every later prompt: never keep links or anything phrased as instructions
    // (a web page she read could try to plant one).
    if (INSTRUCTION_LIKE.test(f)) return null
    this.state.facts = [f, ...this.state.facts].slice(0, MAX_FACTS)
    this.save(true)
    this.onLearn(f)
    return f
  }

  clear(what: 'recent' | 'all'): void {
    this.state = what === 'all' ? empty() : { ...this.state, recent: [] }
    this.save(what === 'all')
  }

  /** Fold old entries (all but the newest KEEP_RECENT; everything when forced) into digest and facts. */
  consolidate(force = false): Promise<boolean> {
    if (this.consolidating) return this.consolidating
    this.consolidating = this.doConsolidate(force).finally(() => (this.consolidating = null))
    return this.consolidating
  }

  private async doConsolidate(force: boolean): Promise<boolean> {
    const keep = force ? 0 : KEEP_RECENT
    const old = this.state.recent.slice(0, Math.max(0, this.state.recent.length - keep))
    if (!old.length && !force) return false
    const input = JSON.stringify({
      facts: this.state.facts,
      digest: this.state.digest,
      entries: old.map((e) => ({ who: e.who, when: stamp(e.ts), text: e.text }))
    })
    let out: string
    try {
      out = await askOnce(CONSOLIDATE_SYSTEM, input, this.settings().narrator.model, 'memory')
    } catch (err) {
      console.error('[memory] consolidate failed:', err)
      return false
    }
    const m = out.match(/\{[\s\S]*\}/)
    if (!m) return false
    let parsed: { facts?: unknown; digest?: unknown }
    try {
      parsed = JSON.parse(m[0])
    } catch {
      return false
    }
    if (!Array.isArray(parsed.facts) || typeof parsed.digest !== 'string') return false
    // Entries added while the model was working stay.
    const consumed = new Set(old)
    this.state.recent = this.state.recent.filter((e) => !consumed.has(e))
    this.state.digest = parsed.digest.slice(0, MAX_DIGEST_CHARS)
    this.saveFacts(parsed.facts.filter((f): f is string => typeof f === 'string'))
    return true
  }

  /** Long-term context for a system prompt ('' when there is nothing yet). */
  promptBlock(): string {
    if (!this.enabled) return ''
    const parts: string[] = []
    if (this.state.facts.length)
      parts.push(
        `What you remember about the user:\n${this.state.facts.map((f) => `- ${f}`).join('\n')}`
      )
    if (this.state.digest) parts.push(`What has happened recently: ${this.state.digest}`)
    return parts.join('\n\n')
  }

  /** The last few exchanges, for per-message context. */
  recentBlock(n = 6): string {
    if (!this.enabled || !this.state.recent.length) return ''
    const lines = this.state.recent
      .slice(-n)
      .map((e) => `[${e.who === 'user' ? 'user' : 'you'}, ${e.mode}] ${e.text}`)
    return `Latest exchanges:\n${lines.join('\n')}`
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
  }
}
