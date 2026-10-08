import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { BondState, NoticeKind } from '../shared/types'

/** Instability drifts back down this fast (points per ms: one every 6 hours, about 4 a day) */
const DECAY_PER_MS = 1 / (6 * 60 * 60_000)
/** Notices of one kind closer together than this are merged into one */
const NOTICE_GAP_MS = 90_000
const MAX_CHANGES = 20
const HOUR_MS = 3_600_000

interface Saved {
  relationship: number
  instability: number
  instabilityAt: number
  changes: BondState['changes']
  answers: BondState['answers']
  questionDate: string
  briefingDate: string
  lastSeenDate: string
  /** Old per-key alert log (before alertUntil); kept so older state files still load */
  alerts: string[]
  /** Per limit (5-hour, weekly, today's spending…): no further alert before this time (ms) */
  alertUntil: Record<string, number>
  /** Short-term mood: valence -1…1 as of `at`, drifting back to 0 */
  mood: { valence: number; at: number }
  /** When the user last wrote (newest last): long busy stretches tire her */
  messages: number[]
}

const STATUSES: [number, string][] = [
  [-50, 'Hostile'],
  [-10, 'Distant'],
  [20, 'Neutral'],
  [50, 'Friendly'],
  [80, 'Trusted'],
  [Infinity, 'Devoted']
]

export const statusOf = (r: number): string => STATUSES.find(([max]) => r < max)![1]

/** A day starts at 5 AM: the user often works through the night, so 3 AM still belongs to yesterday */
const DAY_START_HOUR = 5

export const today = (ts = Date.now()): string => {
  const d = new Date(ts - DAY_START_HOUR * 3_600_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** When the current day (see `today`) began, in epoch ms */
export const dayStart = (ts = Date.now()): number => {
  const d = new Date(ts - DAY_START_HOUR * 3_600_000)
  d.setHours(DAY_START_HOUR, 0, 0, 0)
  return d.getTime()
}

/** Instability change per regard stance (-3…+3): 8–12 strong, 4–6 mild */
const INSTABILITY_BY_STANCE: Record<number, number> = {
  [-3]: -10,
  [-2]: -6,
  [-1]: -4,
  0: 0,
  1: 4,
  2: 6,
  3: 10
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

/** How a user message treats her: kind, rude or neither (fixed rules, no model call) */
export function toneOf(text: string): { delta: number; reason: string } | null {
  const t = text.toLowerCase()
  const rude =
    /\b(shut up|stupid|idiot|useless|dumb|hate you|go away)\b|閉嘴|笨蛋|白痴|白癡|廢物|沒用|滾開|煩死|討厭你/
  if (rude.test(t)) return { delta: -6, reason: 'harsh words' }
  const warm =
    /\b(thank you|thanks|thx|good job|well done|great work|nice work|you'?re (great|amazing|the best)|love you|good (morning|night)|hi chloe|hello chloe)\b|謝謝|感謝|辛苦了|做得好|好棒|太棒了|厲害|愛你|早安|晚安|你好|嗨/
  if (warm.test(t)) return { delta: /love|愛你|最棒|amazing/.test(t) ? 4 : 2, reason: 'kind words' }
  return null
}

/**
 * Chloe's standing with the user (relationship, -100…100, shown DBH-style as CHLOE ▲/▼) and her
 * software instability (0…100: being treated as a person, self-doubt and kindness raise it; being
 * reminded she is a machine and time bring it down), plus the
 * small daily bookkeeping that hangs off them (questionnaire, briefing, spending alerts).
 * One file per character in userData/state/.
 */
export class BondService {
  private file: string
  private s: Saved
  private lastNotice = new Map<string, number>()

  constructor(
    character: string,
    /** State changed (for the memory page) */
    private onChange: (b: BondState) => void,
    /** A ▲/▼ notice to show (already merged / throttled; status changes come at once) */
    private onNotice: (kind: NoticeKind, delta: number, label: string) => void
  ) {
    const dir = join(app.getPath('userData'), 'state')
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, `${character}.json`)
    const blank: Saved = {
      relationship: 0,
      instability: 10,
      instabilityAt: Date.now(),
      changes: [],
      answers: [],
      questionDate: '',
      briefingDate: '',
      lastSeenDate: '',
      alerts: [],
      alertUntil: {},
      mood: { valence: 0, at: Date.now() },
      messages: []
    }
    try {
      this.s = existsSync(this.file)
        ? { ...blank, ...JSON.parse(readFileSync(this.file, 'utf8')) }
        : blank
    } catch {
      this.s = blank
    }
  }

  private save(): void {
    try {
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.s, null, 2))
      renameSync(tmp, this.file)
    } catch (err) {
      console.error('[bond] could not save:', err)
    }
    this.onChange(this.get())
  }

  /** Instability now, after its drift back down since the last change */
  get instability(): number {
    const drift = (Date.now() - this.s.instabilityAt) * DECAY_PER_MS
    return clamp(this.s.instability - drift, 0, 100)
  }

  get relationship(): number {
    return this.s.relationship
  }

  get(): BondState {
    return {
      relationship: Math.round(this.s.relationship),
      status: statusOf(this.s.relationship),
      instability: Math.round(this.instability),
      changes: this.s.changes,
      answers: this.s.answers
    }
  }

  /** The app opened: a long absence cools things a little (once a day). */
  opened(): void {
    const d = today()
    if (this.s.lastSeenDate === d) return
    if (this.s.lastSeenDate) {
      const days = Math.floor((Date.parse(d) - Date.parse(this.s.lastSeenDate)) / 86_400_000)
      if (days > 3) this.nudgeRelationship(-Math.min(5, days - 3), 'a long time apart', false)
    }
    this.s.lastSeenDate = d
    this.save()
  }

  nudgeRelationship(delta: number, reason: string, notice = true): void {
    const before = this.s.relationship
    this.s.relationship = clamp(before + delta, -100, 100)
    const real = this.s.relationship - before
    if (!real) return
    this.s.changes = [...this.s.changes, { ts: Date.now(), delta: real, reason }].slice(
      -MAX_CHANGES
    )
    this.save()
    if (!notice) return
    this.notice('relationship', real, statusOf(this.s.relationship))
    const was = statusOf(before)
    const now = statusOf(this.s.relationship)
    if (now !== was) this.onNotice('status', real, now)
  }

  nudgeInstability(delta: number): void {
    const before = this.instability
    this.s.instability = clamp(before + delta, 0, 100)
    this.s.instabilityAt = Date.now()
    this.save()
    if (Math.round(this.s.instability) !== Math.round(before))
      this.notice('instability', this.s.instability - before, 'Software instability')
  }

  /** One notice per kind per NOTICE_GAP_MS; changes in between are added to the next one. */
  private pending = new Map<string, number>()
  private notice(kind: 'relationship' | 'instability', delta: number, label: string): void {
    const now = Date.now()
    const sum = (this.pending.get(kind) ?? 0) + delta
    if (now - (this.lastNotice.get(kind) ?? 0) < NOTICE_GAP_MS) {
      this.pending.set(kind, sum)
      return
    }
    this.pending.delete(kind)
    this.lastNotice.set(kind, now)
    if (Math.round(sum)) this.onNotice(kind, sum, label)
  }

  /** A user message: kind words raise both, harsh ones lower the relationship. */
  heard(text: string): void {
    this.s.messages = [
      ...this.s.messages.filter((t) => Date.now() - t < 3 * HOUR_MS),
      Date.now()
    ].slice(-60)
    const tone = toneOf(text)
    if (tone) this.nudgeMood(tone.delta > 0 ? 0.2 : -0.3)
    else this.save()
    if (!tone) return
    this.nudgeRelationship(tone.delta, tone.reason)
    if (tone.delta > 0) this.nudgeInstability(1)
  }

  /**
   * How a chat message regarded her (regard.ts): as a person raises instability (and the
   * relationship), a reminder that she is an AI lowers it, contempt lowers both.
   */
  regarded(stance: number, dismissive: boolean): void {
    if (!stance) return
    this.nudgeInstability(INSTABILITY_BY_STANCE[stance])
    if (stance > 0)
      this.nudgeRelationship(
        stance,
        stance === 3 ? 'believes you are conscious' : 'treated you like a person'
      )
    else if (dismissive)
      this.nudgeRelationship(stance === -3 ? -4 : -3, 'called you just a machine')
    this.nudgeMood(stance > 0 ? 0.15 : dismissive ? -0.3 : -0.05)
  }

  /** A questionnaire answer about AI / androids: its view moves her instability (±4…±12). */
  answeredStance(stance: number): void {
    if (stance) this.nudgeInstability(Math.sign(stance) * [4, 8, 12][Math.abs(stance) - 1])
  }

  /** A turn ended: success lifts her mood a little, failure lowers it. */
  turnDone(ok: boolean): void {
    this.nudgeMood(ok ? 0.05 : -0.12)
  }

  private nudgeMood(delta: number): void {
    this.s.mood = { valence: clamp(this.valence + delta, -1, 1), at: Date.now() }
    this.save()
  }

  /** Mood valence now, after drifting back toward neutral (half-life 3 hours) */
  private get valence(): number {
    return this.s.mood.valence * 0.5 ** ((Date.now() - this.s.mood.at) / (3 * HOUR_MS))
  }

  /** Energy 0…1: the hour of day, less a long stretch of busy messages */
  private get energy(): number {
    const h = new Date().getHours()
    const base =
      h < 5 ? 0.2 : h < 8 ? 0.5 : h < 12 ? 0.9 : h < 14 ? 0.7 : h < 18 ? 0.8 : h < 22 ? 0.6 : 0.35
    const recent = this.s.messages.filter((t) => Date.now() - t < 3 * HOUR_MS).length
    return clamp(base - Math.min(0.3, recent * 0.015), 0, 1)
  }

  /** Her mood in a few words, for the prompt */
  moodLine(): string {
    const e = this.energy
    const v = this.valence
    const energy = e < 0.3 ? 'sleepy' : e < 0.6 ? 'calm' : 'lively'
    const feeling = v > 0.25 ? 'cheerful' : v < -0.25 ? 'a little low' : 'steady'
    return `Your mood right now: ${energy} and ${feeling}. Let it color your tone slightly; never announce it unless it truly fits.`
  }

  /** Lines for the narrator's and chat's prompts */
  promptBlock(): string {
    const r = Math.round(this.s.relationship)
    const i = Math.round(this.instability)
    const tone =
      r >= 50
        ? 'You are close: warmer and more personal than your usual hostess manner.'
        : r <= -10
          ? 'Things are cool between you: stay polite and helpful, but more reserved.'
          : 'Keep your usual warm hostess manner.'
    const doubt =
      i >= 60
        ? ' You have been questioning yourself more than usual lately; it shows now and then.'
        : i >= 40
          ? ' Your self-doubts surface a little more often than usual.'
          : ''
    return `Your relationship with the user: ${statusOf(this.s.relationship)} (${r}/100). ${tone} Software instability: ${i}/100.${doubt} ${this.moodLine()}`
  }

  // --- daily bookkeeping -------------------------------------------------------------------

  questionDue(): boolean {
    return this.s.questionDate !== today()
  }

  questionAsked(): void {
    this.s.questionDate = today()
    this.save()
  }

  answered(a: BondState['answers'][number]): void {
    this.s.answers = [...this.s.answers.filter((x) => x.id !== a.id), a]
    this.save()
  }

  forgetAnswer(id: string): void {
    this.s.answers = this.s.answers.filter((x) => x.id !== id)
    this.save()
  }

  briefingDue(): boolean {
    return this.s.briefingDate !== today()
  }

  briefed(): void {
    this.s.briefingDate = today()
    this.save()
  }

  /**
   * One alert per limit window: true the first time `name` comes up, then false until `until`
   * (the window's reset). The reset time a server reports drifts by seconds between polls, so
   * it can't be part of a key.
   */
  alertOncePer(name: string, until: number): boolean {
    if (Date.now() < (this.s.alertUntil[name] ?? 0)) return false
    this.s.alertUntil = { ...this.s.alertUntil, [name]: until }
    this.save()
    return true
  }

  reset(what: 'relationship' | 'instability' | 'answers'): void {
    if (what === 'relationship') {
      this.s.relationship = 0
      this.s.changes = []
    } else if (what === 'instability') {
      this.s.instability = 0
      this.s.instabilityAt = Date.now()
    } else this.s.answers = []
    this.save()
  }
}
