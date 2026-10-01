import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type {
  ClaudeEvent,
  HelperUsageTotal,
  LimitWindow,
  UsageDay,
  UsageHistory
} from '../shared/types'
import type { HelperUsage } from './claude/helperUsage'

type TurnRecord = {
  k: 'turn'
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
type AnyRecord = TurnRecord | LimitRecord | HelperRecord

/** Sample plan utilization at most this often. */
const LIMIT_SAMPLE_MS = 60 * 60 * 1000

const dayKey = (ts: number): string => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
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

  /** Per-day totals for the last `days` days (empty days included), per-project totals, limit samples. */
  async history(days: number): Promise<UsageHistory> {
    await this.writing
    let text = ''
    try {
      text = await readFile(this.file, 'utf8')
    } catch {
      // no history yet
    }
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    start.setDate(start.getDate() - (days - 1))
    const since = start.getTime()

    const byDay = new Map<string, UsageDay>()
    for (let i = 0; i < days; i++) {
      const d = new Date(since)
      d.setDate(d.getDate() + i)
      const date = dayKey(d.getTime())
      byDay.set(date, {
        date,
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

    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let rec: AnyRecord
      try {
        rec = JSON.parse(line)
      } catch {
        continue
      }
      if (rec.ts < since) continue
      if (rec.k === 'limits') {
        limits.push({ ts: rec.ts, fiveHour: rec.fiveHour, week: rec.week })
        continue
      }
      if (rec.k === 'helper') {
        const day = byDay.get(dayKey(rec.ts))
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
      const day = byDay.get(dayKey(rec.ts))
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
      limits
    }
  }
}
