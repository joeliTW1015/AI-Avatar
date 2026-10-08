import { type FSWatcher, readdirSync, statSync, watch } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import type { AppSession, StudyEntry } from '../../shared/types'
import { studyHidden, studyKind } from '../../shared/studyFiles'

/** Folders watched one by one at most (deeper ones are caught when the window gets focus) */
const MAX_WATCHED = 2000
/** Entries the polling fallback compares at most */
const MAX_POLLED = 20_000
const DEBOUNCE_MS = 300
/** A file is taken as written when its stamp holds this long */
const SETTLE_MS = 250
const POLL_MS = 3000

/** The folder a study page reads: its folder, or the folder of its one document. */
export function studyRoot(s: AppSession): string {
  return s.folder ?? (s.doc ? dirname(s.doc) : s.cwd)
}

/** Size and modification time: tells whether a file changed (and finds it again after a move). */
export function stamp(path: string): string | null {
  const st = statSync(path, { throwIfNoEntry: false })
  return st?.isFile() ? `${st.size}:${Math.round(st.mtimeMs)}` : null
}

/** A path under the root from a relative one; throws for anything outside it. */
export function resolveIn(root: string, rel: string): string {
  const file = join(root, normalize(rel))
  const r = relative(root, file)
  if (!r || r.startsWith('..') || isAbsolute(r)) throw new Error('Not inside the studied folder')
  return file
}

const toRel = (root: string, p: string): string => relative(root, p).split(sep).join('/')

/** Folder first, then natural name order (week2 before week10). */
const byName = (a: StudyEntry, b: StudyEntry): number =>
  Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true })

/**
 * The entries of one folder of a study page (`dir` relative to its root, '' = the root). A
 * single-file session lists just its document. Hidden entries and the session's own folder (when
 * it lies inside) are left out.
 */
export function listDir(s: AppSession, dir: string): StudyEntry[] {
  const root = studyRoot(s)
  if (!s.folder) {
    if (dir || !s.doc) return []
    const st = statSync(s.doc, { throwIfNoEntry: false })
    const name = basename(s.doc)
    return [
      {
        rel: name,
        name,
        dir: false,
        kind: studyKind(name),
        size: st?.size ?? 0,
        mtime: st?.mtimeMs ?? 0
      }
    ]
  }
  const abs = dir ? resolveIn(root, dir) : root
  const out: StudyEntry[] = []
  for (const d of readdirSync(abs, { withFileTypes: true })) {
    if (studyHidden(d.name)) continue
    const p = join(abs, d.name)
    if (p === s.cwd) continue
    const st = statSync(p, { throwIfNoEntry: false })
    if (!st) continue
    const isDir = st.isDirectory()
    if (!isDir && !st.isFile()) continue
    out.push({
      rel: toRel(root, p),
      name: d.name,
      dir: isDir,
      kind: isDir ? null : studyKind(d.name),
      size: isDir ? 0 : st.size,
      mtime: st.mtimeMs
    })
  }
  return out.sort(byName)
}

/**
 * The files of a studied folder for the tutor's prompt: shallow ones first (breadth-first), at
 * most `max` names, plus how many more there are (counted up to a limit).
 */
export function overview(
  root: string,
  ignore: string,
  max: number
): { files: string[]; more: number } {
  const files: string[] = []
  let more = 0
  const queue = [root]
  while (queue.length && files.length + more < MAX_POLLED) {
    const dir = queue.shift()!
    let list
    try {
      list = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    for (const d of list) {
      const p = join(dir, d.name)
      if (studyHidden(d.name) || p === ignore) continue
      if (d.isDirectory()) queue.push(p)
      else if (d.isFile()) {
        if (files.length < max) files.push(toRel(root, p))
        else more++
      }
    }
  }
  return { files, more }
}

type Emit = (dirs: string[], files: { rel: string; stamp: string | null }[]) => void

/**
 * Watches a studied folder so the reader follows the disk: files added, changed, moved or
 * deleted elsewhere. Each folder gets its own (non-recursive) watcher, so hidden folders and
 * node_modules cost nothing; if watching fails (inotify limit, network drive) — or
 * AVATAR_STUDY_POLL is set — it compares the tree every few seconds instead. Changes are batched,
 * and a file is reported only once its size and time hold still (not while being written).
 */
export class StudyWatcher {
  private watchers = new Map<string, FSWatcher>()
  private pending = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private polling: { timer: ReturnType<typeof setInterval>; snap: Map<string, string> } | null =
    null
  private closed = false

  constructor(
    private root: string,
    /** The session's own folder, when it is inside the root (its notes must not count) */
    private ignore: string,
    private emit: Emit
  ) {
    if (process.env.AVATAR_STUDY_POLL) this.startPolling()
    else this.addTree(root)
  }

  close(): void {
    this.closed = true
    for (const w of this.watchers.values()) w.close()
    this.watchers.clear()
    if (this.timer) clearTimeout(this.timer)
    if (this.polling) clearInterval(this.polling.timer)
    this.polling = null
  }

  private skip(p: string): boolean {
    return p === this.ignore || p.startsWith(this.ignore + sep) || studyHidden(basename(p))
  }

  /** Watch a folder and the folders below it. */
  private addTree(dir: string): void {
    if (this.closed || this.polling || this.watchers.has(dir) || this.skip(dir)) return
    if (this.watchers.size >= MAX_WATCHED) return
    try {
      const w = watch(dir, (_type, name) => {
        if (name && studyHidden(String(name).split(/[/\\]/)[0])) return
        this.touch(name ? join(dir, String(name)) : dir)
      })
      w.on('error', () => {
        this.unwatch(dir)
        // The root itself can't be watched any more: compare the tree instead.
        if (dir === this.root && !this.closed) this.startPolling()
      })
      this.watchers.set(dir, w)
    } catch (err) {
      console.warn('[study] cannot watch, polling instead:', (err as Error).message)
      this.startPolling()
      return
    }
    let names: string[] = []
    try {
      names = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
    } catch {
      return
    }
    for (const n of names) this.addTree(join(dir, n))
  }

  private unwatch(dir: string): void {
    for (const [d, w] of this.watchers)
      if (d === dir || d.startsWith(dir + sep)) {
        w.close()
        this.watchers.delete(d)
      }
  }

  private touch(p: string): void {
    if (this.skip(p)) return
    this.pending.add(p)
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), DEBOUNCE_MS)
  }

  private async flush(): Promise<void> {
    this.timer = null
    const paths = [...this.pending]
    this.pending.clear()
    const first = new Map(paths.map((p) => [p, stamp(p)]))
    await new Promise((r) => setTimeout(r, SETTLE_MS))
    if (this.closed) return
    const dirs = new Set<string>()
    const files: { rel: string; stamp: string | null }[] = []
    for (const p of paths) {
      const st = statSync(p, { throwIfNoEntry: false })
      const now = st?.isFile() ? `${st.size}:${Math.round(st.mtimeMs)}` : null
      // Still being written: look again shortly.
      if (now !== first.get(p)) {
        this.touch(p)
        continue
      }
      const parent = dirname(p)
      if (parent === this.root || parent.startsWith(this.root + sep))
        dirs.add(toRel(this.root, parent))
      if (st?.isDirectory()) {
        dirs.add(toRel(this.root, p))
        this.addTree(p)
      } else if (!st) {
        this.unwatch(p)
        files.push({ rel: toRel(this.root, p), stamp: null })
      } else files.push({ rel: toRel(this.root, p), stamp: now })
    }
    if (dirs.size || files.length) this.emit([...dirs], files)
  }

  /** Every entry under the root: files by stamp, folders as 'dir' */
  private snapshot(): Map<string, string> {
    const snap = new Map<string, string>()
    const walk = (dir: string): void => {
      let list
      try {
        list = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const d of list) {
        if (snap.size >= MAX_POLLED) return
        const p = join(dir, d.name)
        if (this.skip(p)) continue
        if (d.isDirectory()) {
          snap.set(p, 'dir')
          walk(p)
        } else if (d.isFile()) {
          const st = stamp(p)
          if (st) snap.set(p, st)
        }
      }
    }
    walk(this.root)
    return snap
  }

  private startPolling(): void {
    if (this.polling || this.closed) return
    for (const w of this.watchers.values()) w.close()
    this.watchers.clear()
    const state = {
      snap: this.snapshot(),
      timer: setInterval(() => {
        const next = this.snapshot()
        for (const [p, v] of next) if (state.snap.get(p) !== v) this.touch(p)
        for (const p of state.snap.keys()) if (!next.has(p)) this.touch(p)
        state.snap = next
      }, POLL_MS)
    }
    this.polling = state
  }
}
