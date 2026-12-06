import { appendFile, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type {
  ClaudeEvent,
  HelperUsageTotal,
  LimitWindow,
  ModelUsageTotal,
  SourceUsageTotal,
  UsageDay,
  UsageUnit,
  UsageHistory,
  UsageSource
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
  /** Absent = 'claude' (older records) */
  source?: UsageSource
  costUsd: number
  durationMs: number
  input: number
  output: number
  cache: number
}
type LimitRecord = {
  k: 'limits'
  ts: number
  fiveHour: number | null
  week: number | null
  source?: string
}
type HelperRecord = { k: 'helper'; ts: number } & HelperUsage
/** Turns before `until` were rebuilt from Claude Code's transcripts (once) */
type BackfillRecord = { k: 'backfill'; ts: number; until: number; turns: number }
type AnyRecord = TurnRecord | LimitRecord | HelperRecord | BackfillRecord

/** Sample plan utilization at most this often. */
const LIMIT_SAMPLE_MS = 60 * 60 * 1000

/** 5-minute bucket size for UsageUnit === 'minute' (e.g. 12 buckets = past 1 hour) */
const MINUTE_STEP = 5

const pad2 = (n: number): string => String(n).padStart(2, '0')

const dayKey = (ts: number): string => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
/** Bucket key: local day, hour ("YYYY-MM-DD HH"), or 5-min slot ("YYYY-MM-DD HH:MM") */
const bucketKey = (ts: number, unit: UsageUnit): string => {
  if (unit === 'day') return dayKey(ts)
  const d = new Date(ts)
  if (unit === 'hour') return `${dayKey(ts)} ${pad2(d.getHours())}`
  const m = Math.floor(d.getMinutes() / MINUTE_STEP) * MINUTE_STEP
  return `${dayKey(ts)} ${pad2(d.getHours())}:${pad2(m)}`
}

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
    sessionId: string | null,
    source: UsageSource = 'claude'
  ): void {
    const costUsd = ev.turnCostUsd ?? 0
    const input = ev.tokens?.input ?? 0
    const output = ev.tokens?.output ?? 0
    const cache = ev.tokens?.cache ?? 0
    if (source === 'claude' && ev.turnCostUsd === undefined) return
    if (source !== 'claude' && input + output + cache === 0 && ev.interrupted) return
    this.append({
      k: 'turn',
      ts: Date.now(),
      cwd,
      sessionId,
      model: ev.model ?? '',
      source,
      costUsd,
      durationMs: ev.durationMs,
      input,
      output,
      cache
    })
  }

  /** One of the app's own small-model calls (narrator, memory, dictation, git). */
  recordHelper(u: HelperUsage): void {
    this.append({ k: 'helper', ts: Date.now(), ...u })
  }

  recordLimits(fiveHour: LimitWindow | null, week: LimitWindow | null, source?: string): void {
    if (!fiveHour && !week) return
    const now = Date.now()
    if (now - this.lastLimitAt < LIMIT_SAMPLE_MS) return
    this.lastLimitAt = now
    this.append({
      k: 'limits',
      ts: now,
      fiveHour: fiveHour?.utilization ?? null,
      week: week?.utilization ?? null,
      ...(source ? { source } : {})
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
    if (unit === 'minute') {
      start.setSeconds(0, 0)
      start.setMinutes(Math.floor(start.getMinutes() / MINUTE_STEP) * MINUTE_STEP)
      start.setMinutes(start.getMinutes() - (count - 1) * MINUTE_STEP)
    } else {
      start.setMinutes(0, 0, 0)
      if (unit === 'day') {
        start.setHours(0)
        start.setDate(start.getDate() - (count - 1))
      } else start.setHours(start.getHours() - (count - 1))
    }
    const since = start.getTime()

    const byDay = new Map<string, UsageDay>()
    for (let i = 0; i < count; i++) {
      const d = new Date(since)
      if (unit === 'day') d.setDate(d.getDate() + i)
      else if (unit === 'hour') d.setHours(d.getHours() + i)
      else d.setMinutes(d.getMinutes() + i * MINUTE_STEP)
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
    const projects = new Map<
      string,
      {
        cwd: string
        costUsd: number
        turns: number
        inputTokens: number
        outputTokens: number
        cacheTokens: number
      }
    >()
    const limits: UsageHistory['limits'] = []
    const helpers = new Map<string, HelperUsageTotal>()
    const sources = new Map<UsageSource, SourceUsageTotal>()
    const models = new Map<string, ModelUsageTotal>()
    const addSource = (
      source: UsageSource,
      model: string,
      isTurn: boolean,
      costUsd: number,
      input: number,
      output: number,
      cache: number
    ): void => {
      const s = sources.get(source) ?? {
        source,
        turns: 0,
        calls: 0,
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0
      }
      if (isTurn) s.turns++
      else s.calls++
      s.costUsd += costUsd
      s.inputTokens += input
      s.outputTokens += output
      s.cacheTokens += cache
      sources.set(source, s)
      const mName = model.trim() || 'Default'
      const mKey = `${source}\0${mName}`
      const m = models.get(mKey) ?? {
        source,
        model: mName,
        turns: 0,
        calls: 0,
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0
      }
      if (isTurn) m.turns++
      else m.calls++
      m.costUsd += costUsd
      m.inputTokens += input
      m.outputTokens += output
      m.cacheTokens += cache
      models.set(mKey, m)
    }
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
        limits.push({
          ts: rec.ts,
          fiveHour: rec.fiveHour,
          week: rec.week,
          ...(rec.source ? { source: rec.source } : {})
        })
        continue
      }
      if (rec.k === 'helper') {
        const day = byDay.get(bucketKey(rec.ts, unit))
        if (day) {
          day.costUsd += rec.costUsd
          day.helperCostUsd += rec.costUsd
          day.inputTokens += rec.input
          day.outputTokens += rec.output
          day.cacheTokens += rec.cache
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
        addSource(
          rec.provider ?? 'claude',
          rec.model ?? '',
          false,
          rec.costUsd,
          rec.input,
          rec.output,
          rec.cache
        )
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
      const p = projects.get(rec.cwd) ?? {
        cwd: rec.cwd,
        costUsd: 0,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0
      }
      p.costUsd += rec.costUsd
      p.turns++
      p.inputTokens += rec.input
      p.outputTokens += rec.output
      p.cacheTokens += rec.cache
      projects.set(rec.cwd, p)
      addSource(
        rec.source ?? 'claude',
        rec.model ?? '',
        true,
        rec.costUsd,
        rec.input,
        rec.output,
        rec.cache
      )
    }
    const tokOf = (x: { inputTokens: number; outputTokens: number; cacheTokens: number }): number =>
      x.inputTokens + x.outputTokens + x.cacheTokens
    return {
      days: [...byDay.values()],
      projects: [...projects.values()].sort((a, b) => b.costUsd - a.costUsd || tokOf(b) - tokOf(a)),
      helpers: [...helpers.values()].sort((a, b) => b.costUsd - a.costUsd || tokOf(b) - tokOf(a)),
      sources: [...sources.values()].sort((a, b) => tokOf(b) - tokOf(a) || b.costUsd - a.costUsd),
      models: [...models.values()].sort((a, b) => tokOf(b) - tokOf(a) || b.costUsd - a.costUsd),
      limits,
      ...(backfilledUntil ? { backfilledUntil } : {})
    }
  }
}
