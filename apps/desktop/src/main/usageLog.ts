import { appendFile, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type {
  ClaudeEvent,
  HelperUsageTotal,
  LimitWindow,
  UsageDay,
  UsageUnit,
  UsageHistory
} from '../shared/types'
import type { HelperUsage } from './claude/helperUsage'
import { backfillTurns, repairedCost } from './usageBackfill'

type TurnRecord = {
  k: 'turn'
  /** Estimated from a transcript (backfill), not reported by the SDK */
  bf?: 1
  /** Cost re-estimated from tokens: the recorded one included a resumed session's earlier spend */
  fx?: 1
  ts: number
  cwd: string
  sessionId: string | null
  model: string
  costUsd: number
  durationMs: number
  input: number
  output: number
  cache: number
}
type LimitRecord = { k: 'limits'; ts: number; fiveHour: number | null; week: number | null }
type HelperRecord = { k: 'helper'; ts: number } & HelperUsage
/** Turns before `until` were rebuilt from Claude Code's transcripts (once) */
type BackfillRecord = { k: 'backfill'; ts: number; until: number; turns: number }
type AnyRecord = TurnRecord | LimitRecord | HelperRecord | BackfillRecord

/** Sample plan utilization at most this often. */
const LIMIT_SAMPLE_MS = 60 * 60 * 1000

const dayKey = (ts: number): string => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
/** Bucket key: the local day, or the local hour ("YYYY-MM-DD HH") */
const bucketKey = (ts: number, unit: UsageUnit): string =>
  unit === 'hour' ? `${dayKey(ts)} ${String(new Date(ts).getHours()).padStart(2, '0')}` : dayKey(ts)

/** Append-only usage history in <userData>/usage.jsonl: one line per turn, hourly limit samples. */
export class UsageLog {
  private file = join(app.getPath('userData'), 'usage.jsonl')
  private lastLimitAt = 0
  private writing: Promise<void> = Promise.resolve()

  private append(rec: AnyRecord): void {
    this.writing = this.writing
      .then(() => appendFile(this.file, JSON.stringify(rec) + '\n'))
      .catch((err) => console.error('[usage] write failed:', err))
  }

  recordTurn(
    ev: Extract<ClaudeEvent, { t: 'result' }>,
    cwd: string,
    sessionId: string | null
  ): void {
    if (ev.turnCostUsd === undefined) return
    this.append({
      k: 'turn',
      ts: Date.now(),
      cwd,
      sessionId,
      model: ev.model ?? '',
      costUsd: ev.turnCostUsd,
      durationMs: ev.durationMs,
      input: ev.tokens?.input ?? 0,
      output: ev.tokens?.output ?? 0,
      cache: ev.tokens?.cache ?? 0
    })
  }

  /** One of the app's own small-model calls (narrator, memory, dictation, git). */
  recordHelper(u: HelperUsage): void {
    this.append({ k: 'helper', ts: Date.now(), ...u })
  }

  recordLimits(fiveHour: LimitWindow | null, week: LimitWindow | null): void {
    if (!fiveHour && !week) return
    const now = Date.now()
    if (now - this.lastLimitAt < LIMIT_SAMPLE_MS) return
    this.lastLimitAt = now
    this.append({
      k: 'limits',
      ts: now,
      fiveHour: fiveHour?.utilization ?? null,
      week: week?.utilization ?? null
    })
  }

  /**
   * Once: add the turns from before this log existed, rebuilt from Claude Code's transcripts, and
   * rewrite the file in time order. Returns how many were added (0 when already done).
   */
  backfill(): Promise<number> {
    const job = this.writing.then(async () => {
      let text = ''
      try {
        text = await readFile(this.file, 'utf8')
      } catch {
        // no history yet
      }
      const records: AnyRecord[] = []
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        try {
          records.push(JSON.parse(line))
        } catch {
          // a torn line
        }
      }
      if (records.some((r) => r.k === 'backfill')) return 0
      const firstTurn = Math.min(...records.filter((r) => r.k === 'turn').map((r) => r.ts))
      const until = Number.isFinite(firstTurn) ? firstTurn : Date.now()
      const old = await backfillTurns(until)
      // Also repair turns recorded with a resumed session's whole earlier cost.
      let repaired = 0
      for (const r of records) {
        if (r.k !== 'turn') continue
        const fixed = repairedCost(r.model, r.costUsd, r.input, r.output, r.cache)
        if (fixed === null) continue
        r.costUsd = fixed
        r.fx = 1
        repaired++
      }
      if (repaired) console.log(`[usage] repaired ${repaired} turns with a resumed session's total`)
      const all: AnyRecord[] = [...records, ...old].sort((a, b) => a.ts - b.ts)
      all.push({ k: 'backfill', ts: Date.now(), until, turns: old.length })
      const tmp = `${this.file}.tmp`
      await writeFile(tmp, all.map((r) => JSON.stringify(r)).join('\n') + '\n')
      await rename(tmp, this.file)
      return old.length
    })
    this.writing = job.then(
      () => undefined,
      (err) => console.error('[usage] backfill failed:', err)
    )
    return job
  }

  /** Turns and cost (turns + the app's own calls) between two times, with the projects worked on. */
  async totals(
    since: number,
    until = Infinity
  ): Promise<{
    turns: number
    costUsd: number
    projects: string[]
    inputTokens: number
    outputTokens: number
  }> {
    await this.writing
    let text = ''
    try {
      text = await readFile(this.file, 'utf8')
    } catch {
      // no history yet
    }
    let turns = 0
    let costUsd = 0
    let inputTokens = 0
    let outputTokens = 0
    const projects = new Set<string>()
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let rec: AnyRecord
      try {
        rec = JSON.parse(line)
      } catch {
        continue
      }
      if (rec.ts < since || rec.ts >= until) continue
      if (rec.k === 'turn') {
        turns++
        costUsd += rec.costUsd
        inputTokens += rec.input ?? 0
        outputTokens += rec.output ?? 0
        if (rec.cwd) projects.add(rec.cwd)
      } else if (rec.k === 'helper') costUsd += rec.costUsd
    }
    return { turns, costUsd, projects: [...projects], inputTokens, outputTokens }
  }

  /** When the user last finished a turn with Claude (null when there is no history). */
  async lastTurnAt(): Promise<number | null> {
    await this.writing
    try {
      const lines = (await readFile(this.file, 'utf8')).trimEnd().split('\n').reverse()
      for (const line of lines) {
        const rec = JSON.parse(line) as AnyRecord
        if (rec.k === 'turn') return rec.ts
      }
    } catch {
      // no history yet, or a torn last line
    }
    return null
  }

  /**
   * Totals for the last `count` days or hours (empty buckets included), per-project totals,
   * limit samples.
   */
  async history(count: number, unit: UsageUnit = 'day'): Promise<UsageHistory> {
    await this.writing
    let text = ''
    try {
      text = await readFile(this.file, 'utf8')
    } catch {
      // no history yet
    }
    const start = new Date()
    start.setMinutes(0, 0, 0)
    if (unit === 'day') start.setHours(0)
    if (unit === 'day') start.setDate(start.getDate() - (count - 1))
    else start.setHours(start.getHours() - (count - 1))
    const since = start.getTime()

    const byDay = new Map<string, UsageDay>()
    for (let i = 0; i < count; i++) {
      const d = new Date(since)
      if (unit === 'day') d.setDate(d.getDate() + i)
      else d.setHours(d.getHours() + i)
      const date = bucketKey(d.getTime(), unit)
      byDay.set(date, {
        date,
        ts: d.getTime(),
        costUsd: 0,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0,
        helperCostUsd: 0
      })
    }
    const projects = new Map<string, { cwd: string; costUsd: number; turns: number }>()
    const limits: UsageHistory['limits'] = []
    const helpers = new Map<string, HelperUsageTotal>()
    let backfilledUntil: number | undefined

    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let rec: AnyRecord
      try {
        rec = JSON.parse(line)
      } catch {
        continue
      }
      if (rec.ts < since && rec.k !== 'backfill') continue
      if (rec.k === 'limits') {
        limits.push({ ts: rec.ts, fiveHour: rec.fiveHour, week: rec.week })
        continue
      }
      if (rec.k === 'helper') {
        const day = byDay.get(bucketKey(rec.ts, unit))
        if (day) {
          day.costUsd += rec.costUsd
          day.helperCostUsd += rec.costUsd
        }
        const h = helpers.get(rec.kind) ?? {
          kind: rec.kind,
          costUsd: 0,
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheTokens: 0
        }
        h.costUsd += rec.costUsd
        h.calls++
        h.inputTokens += rec.input
        h.outputTokens += rec.output
        h.cacheTokens += rec.cache
        helpers.set(rec.kind, h)
        continue
      }
      if (rec.k === 'backfill') {
        backfilledUntil = rec.until
        continue
      }
      if (rec.k !== 'turn') continue
      const day = byDay.get(bucketKey(rec.ts, unit))
      if (day) {
        day.costUsd += rec.costUsd
        day.turns++
        day.inputTokens += rec.input
        day.outputTokens += rec.output
        day.cacheTokens += rec.cache
      }
      const p = projects.get(rec.cwd) ?? { cwd: rec.cwd, costUsd: 0, turns: 0 }
      p.costUsd += rec.costUsd
      p.turns++
      projects.set(rec.cwd, p)
    }
    return {
      days: [...byDay.values()],
      projects: [...projects.values()].sort((a, b) => b.costUsd - a.costUsd),
      helpers: [...helpers.values()].sort((a, b) => b.costUsd - a.costUsd),
      limits,
      ...(backfilledUntil ? { backfilledUntil } : {})
    }
  }
}
