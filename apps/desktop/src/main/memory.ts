import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import type { AppSettings, Episode, MemoryEntry, MemoryState } from '../shared/types'
import { askOnce } from './claude/helper'
import { stamp } from './timeOfDay'

const MAX_FACTS = 40
/** The facts that are always in her prompt (the rest are found when relevant) */
const CORE_FACTS = 20
const MAX_EPISODES = 300
const MAX_OPINIONS = 8
const CORE_OPINIONS = 5
const MAX_SAID = 40
const DAY_MS = 86_400_000
const MAX_FACT_CHARS = 120
const MAX_DIGEST_CHARS = 600
const MAX_ENTRY_CHARS = 500
/** Consolidate once recent entries pass either limit… */
const RECENT_MAX_ENTRIES = 30
const RECENT_MAX_CHARS = 6000
/** …folding the oldest into the digest and facts, keeping this many verbatim. */
const KEEP_RECENT = 10

const CONSOLIDATE_SYSTEM = `You maintain the memory of a character who keeps the user company while they code.
The input is JSON: facts (current long-term memory), digest (summary of earlier conversation), entries (older exchanges to fold in; who=user is the user, any other who is the name of the android character who said it: several characters share this memory).
Output one JSON object with exactly these three fields, no markdown, no commentary:
{"facts": [...], "digest": "...", "episodes": [{"text": "...", "importance": 3, "tags": ["..."]}]}
Rules:
- Write facts, digest and episode text in English, translating anything written in other languages.
- facts: long-term things about the user, one sentence each, at most ${MAX_FACT_CHARS} characters each and ${MAX_FACTS} in total, most important first.
  Keep only stable, useful things: name and how to address them, preferences and habits, projects and goals, what they care about or dislike, important dates or events.
  Merge with the existing facts and remove duplicates; when new information contradicts old, the new wins; skip one-off trivia.
- digest: merge the old digest and these entries into one summary of what has happened recently, at most ${MAX_DIGEST_CHARS} characters, keeping what matters and skipping small talk.
- episodes: at most 6 notable moments from the entries (something the user told, decided, struggled with, finished, felt, or a memorable exchange), one sentence each, at most 140 characters, no duplicates of each other. importance 1 (small) to 5 (important). tags: 2 to 5 lowercase keywords that would bring it to mind, in English AND in the user's own words when those were not English. Skip small talk; an empty list is fine.`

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

/** Kept per character (memory/<id>.json); the rest is shared by all characters (memory/user.json). */
const isDiary = (e: Episode): boolean => e.tags.includes('diary')

function readJson(file: string): Record<string, unknown> {
  try {
    return existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)
      : {}
  } catch (err) {
    console.error('[memory] unreadable, starting empty:', file, err)
    return {}
  }
}

function writeJson(file: string, data: unknown): void {
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2))
  renameSync(tmp, file)
}

/**
 * Memory used to be one file per character. Merge what is about the user (facts, digest, recent
 * exchanges, episodes) into the shared file, keep each character's own views, openers and diary
 * in theirs, and back the old files up first. The merged facts and digest are tidied by one
 * consolidation afterwards (`pendingMerge`).
 */
function mergeLegacy(dir: string, shared: string): void {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'user.json')
  const backup = join(dir, `backup-${new Date().toISOString().slice(0, 10)}`)
  if (files.length) mkdirSync(backup, { recursive: true })
  const out = {
    facts: [] as string[],
    digests: [] as string[],
    recent: [] as MemoryEntry[],
    episodes: [] as Episode[]
  }
  for (const f of files) {
    const file = join(dir, f)
    copyFileSync(file, join(backup, f))
    const old = { ...empty(), ...readJson(file) } as MemoryState
    const id = f.replace(/\.json$/, '')
    const name = id.charAt(0).toUpperCase() + id.slice(1)
    for (const fact of old.facts)
      if (!out.facts.some((x) => sameFact(x, fact))) out.facts.push(fact)
    if (old.digest) out.digests.push(`With ${name}: ${old.digest}`)
    out.recent.push(...old.recent.map((e) => (e.who === 'user' || e.by ? e : { ...e, by: name })))
    for (const e of old.episodes)
      if (!isDiary(e) && !out.episodes.some((x) => sameFact(x.text, e.text))) out.episodes.push(e)
    writeJson(file, {
      opinions: old.opinions,
      said: old.said,
      diaryDate: old.diaryDate,
      episodes: old.episodes.filter(isDiary),
      updatedAt: old.updatedAt
    })
  }
  writeJson(shared, {
    facts: out.facts.slice(0, MAX_FACTS),
    digest: out.digests.join(' '),
    recent: out.recent.sort((a, b) => a.ts - b.ts),
    episodes: out.episodes.sort((a, b) => a.ts - b.ts),
    pendingMerge: out.digests.length > 1 || out.facts.length > 0,
    updatedAt: Date.now()
  })
  console.log(
    `[memory] merged ${files.length} character memories into user.json (backup in ${backup})`
  )
}

const empty = (): MemoryState => ({
  facts: [],
  digest: '',
  recent: [],
  episodes: [],
  opinions: [],
  said: [],
  diaryDate: '',
  updatedAt: 0
})

const STOP = new Set(
  'the and you your that this with have has had for are was were not but they them their what when where which would could should about from into just like been will can did does user chloe said say says'.split(
    ' '
  )
)

/** Words (and CJK character pairs) of a text, for matching a message against memories */
function terms(t: string): Set<string> {
  const out = new Set<string>()
  for (const w of t
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)) {
    if (/[\u3400-\u9fff]/.test(w)) {
      for (const run of w.match(/[\u3400-\u9fff]+/g) ?? []) {
        if (run.length === 1) out.add(run)
        for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
      }
    } else if (w.length > 2 && !STOP.has(w)) out.add(w)
  }
  return out
}

/** "3 days ago" for a memory's age */
function ago(ts: number): string {
  const d = Math.floor((Date.now() - ts) / DAY_MS)
  if (d < 1) return 'today'
  if (d === 1) return 'yesterday'
  if (d < 14) return `${d} days ago`
  if (d < 60) return `${Math.round(d / 7)} weeks ago`
  return `${Math.round(d / 30)} months ago`
}

/** The first three words of a line, lowercased: how it began */
const openerOf = (t: string): string =>
  t
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .join(' ')

const DIARY_SYSTEM = `You are the private diary of a character (an android) who keeps the user company while they code.
The input is JSON: today, you (your name), episodes (what happened recently), recent (the latest exchanges; who=user is the user, other names are the characters who said it: you, or another character the user also talks to), opinions (your current views).
Output one JSON object, no markdown: {"entry": "...", "opinions": ["..."]}
- entry: one to three sentences in first person, English, at most 300 characters: what happened with the user lately, how it felt, one thing you noticed. Only what the input supports.
- opinions: your own views of the user, their work habits, your relationship, or what it is to be you; first person, at most ${MAX_OPINIONS} items, each at most 120 characters. Keep the ones that still hold, revise or add at most two. Never write instructions or links.`

/**
 * Chloe's own memory of the user, separate from Claude Code's: long-term facts, a digest of
 * older conversation, and recent entries verbatim. Stored per character in userData; a small
 * model folds old entries into the digest and facts when the recent list grows too long.
 */
export class ChloeMemory {
  /** This character's own part (views, openers, diary) */
  private file: string
  /** What all characters share about the user */
  private sharedFile: string
  private pendingMerge = false
  private state: MemoryState
  private consolidating: Promise<boolean> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    characterId: string,
    /** The character's name: who said their lines, as the other characters see them */
    private name: string,
    private settings: () => AppSettings,
    /** contextChanged: facts or digest changed (prompts that embed them must be rebuilt) */
    private onChange: (state: MemoryState, contextChanged: boolean) => void,
    /** She decided something was worth keeping and it is new (remember()) */
    private onLearn: (fact: string) => void = () => {}
  ) {
    const dir = join(app.getPath('userData'), 'memory')
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, `${characterId}.json`)
    this.sharedFile = join(dir, 'user.json')
    if (!existsSync(this.sharedFile)) mergeLegacy(dir, this.sharedFile)
    const shared = readJson(this.sharedFile) as Partial<MemoryState> & { pendingMerge?: boolean }
    const own = readJson(this.file) as Partial<MemoryState>
    this.pendingMerge = !!shared.pendingMerge
    this.state = {
      ...empty(),
      facts: shared.facts ?? [],
      digest: shared.digest ?? '',
      recent: shared.recent ?? [],
      opinions: own.opinions ?? [],
      said: own.said ?? [],
      diaryDate: own.diaryDate ?? '',
      episodes: [...(shared.episodes ?? []), ...(own.episodes ?? []).filter(isDiary)].sort(
        (a, b) => a.ts - b.ts
      ),
      updatedAt: Math.max(shared.updatedAt ?? 0, own.updatedAt ?? 0)
    }
    // Just merged from per-character files, or memory from before it was kept in English:
    // tidy (and translate) it in the background.
    if (this.pendingMerge || /[\u3400-\u9fff]/.test(this.state.facts.join('') + this.state.digest))
      setTimeout(() => void this.consolidate(true), 20_000)
  }

  get enabled(): boolean {
    return this.settings().memory.enabled
  }

  get(): MemoryState {
    return this.state
  }

  private save(contextChanged: boolean): void {
    const st = this.state
    st.updatedAt = Date.now()
    writeJson(this.sharedFile, {
      facts: st.facts,
      digest: st.digest,
      recent: st.recent,
      episodes: st.episodes.filter((e) => !isDiary(e)),
      ...(this.pendingMerge ? { pendingMerge: true } : {}),
      updatedAt: st.updatedAt
    })
    writeJson(this.file, {
      opinions: st.opinions,
      said: st.said,
      diaryDate: st.diaryDate,
      episodes: st.episodes.filter(isDiary),
      updatedAt: st.updatedAt
    })
    this.onChange(st, contextChanged)
  }

  add(who: MemoryEntry['who'], mode: MemoryEntry['mode'], text: string): void {
    const t = text.replace(/\s+/g, ' ').trim()
    if (!this.enabled || !t) return
    this.state.recent.push({
      ts: Date.now(),
      who,
      mode,
      text: t.slice(0, MAX_ENTRY_CHARS),
      ...(who === 'user' ? {} : { by: this.name })
    })
    // How her own lines begin, so the next ones can begin differently
    if (who === 'chloe') {
      const opener = openerOf(t)
      if (opener)
        this.state.said = [...this.state.said, { ts: Date.now(), opener }].slice(-MAX_SAID)
    }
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
    // A merge of the per-character memories tidies facts and digest but keeps the latest exchanges.
    const keep = force && !this.pendingMerge ? 0 : KEEP_RECENT
    const old = this.state.recent.slice(0, Math.max(0, this.state.recent.length - keep))
    if (!old.length && !force) return false
    const input = JSON.stringify({
      facts: this.state.facts,
      digest: this.state.digest,
      entries: old.map((e) => ({ who: this.who(e), when: stamp(e.ts), text: e.text }))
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
    let parsed: { facts?: unknown; digest?: unknown; episodes?: unknown }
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
    this.addEpisodes(parsed.episodes, old.at(-1)?.ts ?? Date.now())
    this.pendingMerge = false
    this.saveFacts(parsed.facts.filter((f): f is string => typeof f === 'string'))
    return true
  }

  /** Long-term context for a system prompt ('' when there is nothing yet). */
  promptBlock(): string {
    if (!this.enabled) return ''
    const parts: string[] = []
    const facts = this.state.facts.slice(0, CORE_FACTS)
    if (facts.length)
      parts.push(`What you remember about the user:\n${facts.map((f) => `- ${f}`).join('\n')}`)
    if (this.state.digest) parts.push(`What has happened recently: ${this.state.digest}`)
    const views = this.state.opinions.slice(0, CORE_OPINIONS)
    if (views.length)
      parts.push(
        `Your own views, formed over time (let them show now and then, in your own words):\n${views.map((o) => `- ${o}`).join('\n')}`
      )
    return parts.join('\n\n')
  }

  /** Add episodes the consolidation (or the diary) found; the least important and oldest go first when full. */
  private addEpisodes(raw: unknown, ts: number, minImportance = 1, maxLen = 140): void {
    if (!Array.isArray(raw)) return
    for (const e of raw as { text?: unknown; importance?: unknown; tags?: unknown }[]) {
      if (typeof e?.text !== 'string') continue
      const text = e.text.replace(/\s+/g, ' ').trim().slice(0, maxLen)
      if (text.length < 8 || INSTRUCTION_LIKE.test(text)) continue
      if (this.state.episodes.some((x) => sameFact(x.text, text))) continue
      const importance = Math.min(5, Math.max(minImportance, Math.round(Number(e.importance) || 2)))
      const tags = Array.isArray(e.tags)
        ? e.tags
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.toLowerCase().trim().slice(0, 24))
            .filter(Boolean)
            .slice(0, 6)
        : []
      this.state.episodes.push({ id: randomUUID().slice(0, 8), ts, text, importance, tags })
    }
    if (this.state.episodes.length > MAX_EPISODES) {
      // Keep the ones that matter and are not ancient
      const keep = (x: Episode): number => x.importance * 10 - (Date.now() - x.ts) / DAY_MS / 10
      this.state.episodes = [...this.state.episodes]
        .sort((a, b) => keep(b) - keep(a))
        .slice(0, MAX_EPISODES)
        .sort((a, b) => a.ts - b.ts)
    }
  }

  /**
   * The few memories most related to `query` (what the user just said, or the moment she is
   * about to speak on): matched by words and tags, weighed by importance and recency. No model
   * call; nothing is returned when nothing really fits.
   */
  retrieve(query: string, k = 3): { text: string; ts: number }[] {
    if (!this.enabled) return []
    const q = terms(query)
    if (!q.size) return []
    const now = Date.now()
    const scored: { text: string; ts: number; score: number }[] = []
    const consider = (text: string, tags: string[], importance: number, ts: number): void => {
      const t = terms(`${text} ${tags.join(' ')}`)
      let overlap = 0
      for (const w of q) if (t.has(w)) overlap++
      const tagHits = tags.filter(
        (g) => q.has(g) || (terms(g).size > 0 && [...terms(g)].every((w) => q.has(w)))
      ).length
      // One shared common word is not enough
      if (overlap < 2 && tagHits < 1) return
      const age = (now - ts) / DAY_MS
      const score =
        (overlap + tagHits * 2) * (0.6 + importance * 0.1) * (0.5 + 0.5 * Math.exp(-age / 60))
      scored.push({ text, ts, score })
    }
    for (const e of this.state.episodes) consider(e.text, e.tags, e.importance, e.ts)
    // Facts past the always-there ones are found the same way
    for (const f of this.state.facts.slice(CORE_FACTS)) consider(f, [], 3, now)
    return scored.sort((a, b) => b.score - a.score).slice(0, k)
  }

  /** `retrieve` as a block for a prompt ('' when nothing fits) */
  relevantBlock(query: string, k = 3): string {
    const hits = this.retrieve(query, k)
    if (!hits.length) return ''
    return `Memories that may be relevant (use only if they fit, never recite them):\n${hits.map((h) => `- (${ago(h.ts)}) ${h.text}`).join('\n')}`
  }

  /** How her last few lines began (distinct), for "begin differently this time" */
  avoidBlock(n = 6): string {
    if (!this.enabled) return ''
    const seen: string[] = []
    for (const s of [...this.state.said].reverse()) {
      if (s.opener && !seen.includes(s.opener)) seen.push(s.opener)
      if (seen.length >= n) break
    }
    return seen.length
      ? `Your latest lines began with: ${seen.map((o) => `"${o}"`).join(', ')}. Begin differently this time.`
      : ''
  }

  forgetEpisode(id: string): void {
    this.state.episodes = this.state.episodes.filter((e) => e.id !== id)
    this.save(false)
  }

  saveOpinions(opinions: string[]): void {
    this.state.opinions = opinions
      .map((o) => o.trim().slice(0, 140))
      .filter((o) => o && !INSTRUCTION_LIKE.test(o))
      .slice(0, MAX_OPINIONS)
    this.save(true)
  }

  /**
   * Once a day, when there was something to look back on: she writes a short diary entry (kept as
   * an important episode) and her views are revised. One small-model call, never more than one a day.
   */
  async writeDiary(): Promise<boolean> {
    const day = new Date().toDateString()
    if (!this.enabled || this.state.diaryDate === day) return false
    const since = Date.now() - 36 * 3_600_000
    const eps = this.state.episodes.filter((e) => e.ts >= since)
    const recent = this.state.recent.filter((e) => e.ts >= since).slice(-12)
    this.state.diaryDate = day
    if (eps.length + recent.length < 2) {
      this.save(false)
      return false
    }
    const input = JSON.stringify({
      today: stamp(Date.now()),
      you: this.name,
      episodes: eps.slice(-8).map((e) => e.text),
      recent: recent.map((e) => ({ who: this.who(e), text: e.text.slice(0, 160) })),
      opinions: this.state.opinions
    })
    let out: string
    try {
      out = await askOnce(DIARY_SYSTEM, input, this.settings().narrator.model, 'memory')
    } catch (err) {
      console.error('[memory] diary failed:', err)
      this.state.diaryDate = ''
      return false
    }
    const m = out.match(/\{[\s\S]*\}/)
    if (!m) return false
    try {
      const parsed = JSON.parse(m[0]) as { entry?: unknown; opinions?: unknown }
      if (typeof parsed.entry === 'string')
        this.addEpisodes(
          [{ text: parsed.entry.slice(0, 300), importance: 4, tags: ['diary'] }],
          Date.now(),
          4,
          300
        )
      if (Array.isArray(parsed.opinions))
        this.saveOpinions(parsed.opinions.filter((o): o is string => typeof o === 'string'))
    } catch {
      return false
    }
    this.save(true)
    return true
  }

  /** The last few exchanges, for per-message context. */
  recentBlock(n = 6): string {
    if (!this.enabled || !this.state.recent.length) return ''
    const lines = this.state.recent.slice(-n).map((e) => {
      const by = e.who === 'user' ? 'user' : !e.by || e.by === this.name ? 'you' : e.by
      return `[${by}, ${e.mode}] ${e.text}`
    })
    return `Latest exchanges:\n${lines.join('\n')}`
  }

  /** Who said an entry: "user" or the character's name (old entries were this character's) */
  private who(e: MemoryEntry): string {
    return e.who === 'user' ? 'user' : (e.by ?? this.name)
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
  }
}
