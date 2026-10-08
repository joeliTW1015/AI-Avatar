import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { TodoEntry } from '../shared/types'

/** Finished items are kept this long (for the daily report), then dropped */
const KEEP_DONE_MS = 14 * 86_400_000
const MAX_ITEMS = 200

/** One line, at most 200 characters; empty is refused */
function clean(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim().slice(0, 200)
  if (!t) throw new Error('Write what needs doing')
  return t
}

/**
 * The user's own to-do list (not Claude's task list): kept in userData/todos.json. Adding and
 * finishing items is reported so Chloe can comment, and completing the last open item is the
 * "mission successful" moment.
 */
export class TodoService {
  private file = join(app.getPath('userData'), 'todos.json')
  private items: TodoEntry[] = []

  constructor(
    private onChange: (list: TodoEntry[]) => void,
    /** `quiet`: Chloe did it herself, so she has already said what she wanted to */
    private onAdded: (t: TodoEntry, quiet: boolean) => void,
    /** `cleared`: it was the last open item (and the list is not empty) */
    private onDone: (t: TodoEntry, open: TodoEntry[], cleared: boolean, quiet: boolean) => void
  ) {
    try {
      if (existsSync(this.file)) this.items = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (err) {
      console.error('[todos] unreadable, starting empty:', err)
    }
    this.prune()
  }

  list(): TodoEntry[] {
    return this.items
  }

  open(): TodoEntry[] {
    return this.items.filter((t) => !t.doneAt)
  }

  /** Finished since `since` (epoch ms), before `until` when given */
  doneSince(since: number, until = Infinity): TodoEntry[] {
    return this.items.filter((t) => t.doneAt && t.doneAt >= since && t.doneAt < until)
  }

  add(text: string, quiet = false): TodoEntry {
    const t = clean(text)
    const item: TodoEntry = { id: randomUUID().slice(0, 8), text: t, createdAt: Date.now() }
    this.items = [...this.items, item].slice(-MAX_ITEMS)
    this.save()
    this.onAdded(item, quiet)
    return item
  }

  /** Change an item's wording (its place, state and dates stay) */
  rename(id: string, text: string): void {
    const t = clean(text)
    if (!this.items.some((x) => x.id === id)) return
    this.items = this.items.map((x) => (x.id === id ? { ...x, text: t } : x))
    this.save()
  }

  /** Tick an item (or untick it); finishing the last open one clears the list */
  toggle(id: string, quiet = false): void {
    const cur = this.items.find((t) => t.id === id)
    if (!cur) return
    const item: TodoEntry = { ...cur }
    if (item.doneAt) delete item.doneAt
    else item.doneAt = Date.now()
    this.items = this.items.map((t) => (t.id === id ? item : t))
    this.save()
    if (item.doneAt) {
      const open = this.open()
      this.onDone(item, open, open.length === 0, quiet)
    }
  }

  /** New order of the whole list (`ids`, open and finished alike) */
  reorder(ids: string[]): void {
    const byId = new Map(this.items.map((t) => [t.id, t]))
    const next = [...new Set(ids)].flatMap((id) => byId.get(id) ?? [])
    // Anything the caller left out keeps its relative place at the end
    const rest = this.items.filter((t) => !ids.includes(t.id))
    const order = [...next, ...rest]
    if (order.every((t, i) => t.id === this.items[i].id)) return
    this.items = order
    this.save()
  }

  remove(id: string): void {
    const n = this.items.length
    this.items = this.items.filter((t) => t.id !== id)
    if (this.items.length !== n) this.save()
  }

  clearDone(): void {
    this.items = this.items.filter((t) => !t.doneAt)
    this.save()
  }

  private prune(): void {
    const cut = Date.now() - KEEP_DONE_MS
    this.items = this.items.filter((t) => !t.doneAt || t.doneAt >= cut)
  }

  private save(): void {
    try {
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.items, null, 2))
      renameSync(tmp, this.file)
    } catch (err) {
      console.error('[todos] could not save:', err)
    }
    this.onChange(this.items)
  }
}
