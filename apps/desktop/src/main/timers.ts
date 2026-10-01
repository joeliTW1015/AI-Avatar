import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { Timer } from '../shared/types'

/** A reminder nobody stops rings this long, then gives up */
const RING_MS = 3 * 60_000
/** setTimeout overflows past ~24.8 days; longer waits are re-armed when they get closer */
const MAX_DELAY = 2 ** 31 - 1

/**
 * Reminders (pet mode's timers): kept in userData/timers.json so they survive a restart, each
 * armed with a timeout; one that came due while the app was closed rings at the next launch.
 */
export class TimerService {
  private file = join(app.getPath('userData'), 'timers.json')
  private items = new Map<string, Timer>()
  private armed = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    /** The list changed (for every window) */
    private onChange: (list: Timer[]) => void,
    /** A reminder went off */
    private onRing: (t: Timer) => void
  ) {
    try {
      if (existsSync(this.file))
        for (const t of JSON.parse(readFileSync(this.file, 'utf8')) as Timer[])
          this.items.set(t.id, { ...t, ringing: false })
    } catch (err) {
      console.error('[timers] unreadable, starting empty:', err)
    }
  }

  /** Arm everything (after the windows exist, so a reminder that is due can be heard). */
  start(): void {
    for (const t of this.items.values()) this.arm(t)
  }

  list(): Timer[] {
    return [...this.items.values()].sort((a, b) => a.at - b.at)
  }

  add(req: { label: string; minutes?: number; at?: number }): Timer {
    const label = req.label.trim() || 'Reminder'
    const at =
      req.at ?? Date.now() + Math.max(0.05, Math.min(60 * 24 * 7, req.minutes ?? 0)) * 60_000
    if (!Number.isFinite(at) || at <= Date.now()) throw new Error('Pick a time in the future')
    const t: Timer = { id: randomUUID().slice(0, 8), label, at, createdAt: Date.now() }
    this.items.set(t.id, t)
    this.arm(t)
    this.changed()
    return t
  }

  cancel(id: string): void {
    this.disarm(id)
    if (this.items.delete(id)) this.changed()
  }

  snooze(id: string, minutes: number): void {
    const t = this.items.get(id)
    if (!t) return
    const next = { ...t, at: Date.now() + minutes * 60_000, ringing: false }
    this.items.set(id, next)
    this.arm(next)
    this.changed()
  }

  dispose(): void {
    for (const h of this.armed.values()) clearTimeout(h)
    this.armed.clear()
  }

  private arm(t: Timer): void {
    this.disarm(t.id)
    const wait = t.at - Date.now()
    this.armed.set(
      t.id,
      wait > MAX_DELAY
        ? setTimeout(() => this.arm(t), MAX_DELAY)
        : setTimeout(() => this.ring(t.id), Math.max(0, wait))
    )
  }

  private disarm(id: string): void {
    const h = this.armed.get(id)
    if (h) clearTimeout(h)
    this.armed.delete(id)
  }

  private ring(id: string): void {
    const t = this.items.get(id)
    if (!t) return
    const ringing = { ...t, ringing: true }
    this.items.set(id, ringing)
    this.changed()
    this.onRing(ringing)
    // Nobody stopped it: give up after a while (it did its job).
    this.armed.set(
      id,
      setTimeout(() => {
        if (this.items.get(id)?.ringing) this.cancel(id)
      }, RING_MS)
    )
  }

  private changed(): void {
    try {
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.list(), null, 2))
      renameSync(tmp, this.file)
    } catch (err) {
      console.error('[timers] could not save:', err)
    }
    this.onChange(this.list())
  }
}
