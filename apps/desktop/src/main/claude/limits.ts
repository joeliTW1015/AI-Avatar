import type { ClaudeEvent, Limits, LimitWindow } from '../../shared/types'
import type { Backend } from '../backend/types'

const POLL_MS = 60_000
/** Until the first reading arrives (sessions are still starting), try this often */
const FIRST_POLL_MS = 3000
/** Poll this long after a session starts or a turn ends */
const SOON_MS = 1500
/** Consecutive "no plan windows" answers before the meters are hidden (a blip keeps them) */
const UNAVAILABLE_TO_CLEAR = 3

/**
 * The one source of the plan usage meters. Every session (work tabs and chat) reports into it:
 * a rate-limit event carries a single window and only updates that one; polls go through
 * whichever session happens to be running, and once more right after a window resets.
 */
export class LimitsTracker {
  private cur: Limits = { fiveHour: null, week: null }
  private unavailable = 0
  private timer: ReturnType<typeof setInterval>
  private soon: ReturnType<typeof setTimeout> | null = null
  private resetTimer: ReturnType<typeof setTimeout> | null = null
  private polling = false
  private queued = false
  private queuedSourceChange = false
  private disposed = false
  /** A poll has been answered (or a rate-limit event arrived) */
  private answered = false

  constructor(
    /** Sessions that can read plan limits, in order of preference (the first running one is asked) */
    private sessions: () => Pick<Backend, 'running' | 'fetchLimits'>[],
    private onChange: (l: Limits) => void
  ) {
    this.timer = setInterval(() => void this.poll(), POLL_MS)
    void this.firstPoll()
  }

  /** At launch: keep trying until a session is up and answers, so the meters appear right away. */
  private async firstPoll(): Promise<void> {
    for (let i = 0; i < 40 && !this.disposed && !this.answered; i++) {
      await new Promise((r) => setTimeout(r, FIRST_POLL_MS))
      await this.poll()
    }
  }

  get(): Limits {
    return this.cur
  }

  /** Feed a session event; true when it was a limits event (the tracker reports those itself). */
  observe(ev: ClaudeEvent): boolean {
    if (ev.t === 'limits') {
      this.merge(ev)
      // The event's scale is a guess; the poll's is documented, so let it have the last word.
      this.pollSoon()
      return true
    }
    if (ev.t === 'init' || ev.t === 'result') this.pollSoon()
    return false
  }

  dispose(): void {
    this.disposed = true
    clearInterval(this.timer)
    if (this.soon) clearTimeout(this.soon)
    if (this.resetTimer) clearTimeout(this.resetTimer)
  }

  /** Poll right now (e.g. active page, engine or model changed). */
  refresh(sourceChanged = false): void {
    if (this.disposed) return
    if (this.soon) {
      clearTimeout(this.soon)
      this.soon = null
    }
    if (this.polling) {
      this.queued = true
      this.queuedSourceChange = this.queuedSourceChange || sourceChanged
      return
    }
    void this.poll(sourceChanged)
  }

  private pollSoon(): void {
    if (this.soon) return
    this.soon = setTimeout(() => {
      this.soon = null
      void this.poll()
    }, SOON_MS)
  }

  private async poll(sourceChanged = false): Promise<void> {
    const running = this.sessions().filter((x) => x.running)
    if (!running.length || this.polling) return
    this.polling = true
    try {
      let l: Limits | null = null
      for (const s of running) {
        l = await s.fetchLimits()
        if (l) break
      }
      if (!l) return
      this.answered = true
      if (!l.fiveHour && !l.week) {
        if (++this.unavailable >= UNAVAILABLE_TO_CLEAR && (this.cur.fiveHour || this.cur.week))
          this.set({ fiveHour: null, week: null })
        return
      }
      this.unavailable = 0
      this.merge(l, sourceChanged || (!!l.source && l.source !== this.cur.source))
    } finally {
      this.polling = false
      if (this.queued && !this.disposed) {
        const sc = this.queuedSourceChange
        this.queued = false
        this.queuedSourceChange = false
        void this.poll(sc)
      }
    }
  }

  private merge(l: Limits, replace = false): void {
    this.answered = true
    const next: Limits = replace
      ? { fiveHour: l.fiveHour, week: l.week, ...(l.source ? { source: l.source } : {}) }
      : {
          fiveHour: l.fiveHour ?? this.cur.fiveHour,
          week: l.week ?? this.cur.week,
          ...(l.source || this.cur.source ? { source: l.source ?? this.cur.source } : {})
        }
    if (
      same(next.fiveHour, this.cur.fiveHour) &&
      same(next.week, this.cur.week) &&
      next.source === this.cur.source
    )
      return
    this.set(next)
  }

  private set(l: Limits): void {
    this.cur = l
    this.scheduleReset()
    this.onChange(l)
  }

  /** Ask again just after the earliest window resets, so the meter drops back without a wait. */
  private scheduleReset(): void {
    if (this.resetTimer) clearTimeout(this.resetTimer)
    this.resetTimer = null
    const times = [this.cur.fiveHour, this.cur.week]
      .map((w) => (w?.resetsAt ? new Date(w.resetsAt).getTime() : NaN))
      .filter((t) => Number.isFinite(t) && t > Date.now())
    if (!times.length) return
    const ms = Math.min(...times) - Date.now() + 5000
    // setTimeout overflows past ~24.8 days; the regular poll covers anything that far out.
    if (ms < 2 ** 31 - 1) this.resetTimer = setTimeout(() => void this.poll(), ms)
  }
}

function same(a: LimitWindow | null, b: LimitWindow | null): boolean {
  return a === b || (!!a && !!b && a.utilization === b.utilization && a.resetsAt === b.resetsAt)
}
