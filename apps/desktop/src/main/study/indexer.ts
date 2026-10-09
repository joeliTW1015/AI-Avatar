import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { AppSession, StudySearchHit } from '../../shared/types'
import { studyHidden, studyKind } from '../../shared/studyFiles'
import { officeTool, pdfPages, pdfTextTool, toPdf } from './convert'
import { resolveIn, stamp, studyRoot } from './files'
import { TEXT_DIR, pageFile } from './prompt'
import { dropIndex, indexFresh, writeIndex } from './service'
import { dropRender, ensureRender, renderFresh } from './vector'

/** Files indexed per folder at most, and the largest one */
const MAX_FILES = 500
const MAX_BYTES = 200 * 1024 * 1024
/** Text files searched directly at most, and the largest one */
const MAX_TEXT_FILES = 3000
const MAX_TEXT_BYTES = 2 * 1024 * 1024
const MAX_HITS = 300
/** Characters before and after a search hit (the list shows two lines) */
const BEFORE = 28
const AFTER = 80

/** Every file under a studied folder (hidden ones and the session's own folder left out) */
export function walkFiles(root: string, ignore: string, max: number): string[] {
  const out: string[] = []
  const walk = (dir: string, rel: string): void => {
    let list
    try {
      list = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of list) {
      if (out.length >= max) return
      if (studyHidden(d.name)) continue
      const p = join(dir, d.name)
      if (p === ignore) continue
      const r = rel ? `${rel}/${d.name}` : d.name
      if (d.isDirectory()) walk(p, r)
      else if (d.isFile()) out.push(r)
    }
  }
  walk(root, '')
  return out
}

const isSvg = (rel: string): boolean => /\.svg$/i.test(rel)

/**
 * PDFs get a page-text index (Office files too when LibreOffice is there); SVGs get a PNG render
 * the tutor can look at.
 */
const indexable = (rel: string): boolean => {
  if (isSvg(rel)) return true
  const k = studyKind(rel)
  return !!pdfTextTool() && (k === 'pdf' || (k === 'office' && !!officeTool()))
}

/**
 * Keeps the page text of every PDF / Office file of a folder session current, in the background
 * and one file at a time (`.text/<path>/page-NNNN.txt`), so the tutor can grep the whole folder
 * and the reader's search finds pages. Changed files are redone, deleted ones dropped.
 */
export class StudyIndexer {
  private queue: string[] = []
  private running = false
  private stopped = false
  private done = 0
  private total = 0

  constructor(
    private session: () => AppSession,
    private progress: (done: number, total: number) => void
  ) {}

  /** Look through the folder for files whose index is missing or old. */
  scan(): void {
    const s = this.session()
    if (!s.folder) return
    const files = walkFiles(s.folder, s.cwd, 20_000).filter(indexable).slice(0, MAX_FILES)
    for (const rel of files) {
      const path = resolveIn(s.folder, rel)
      if (isSvg(rel) ? !renderFresh(s, rel, path) : !indexFresh(s, rel, path)) this.add(rel)
    }
    this.kick()
  }

  /** Files that changed on disk (stamp null: gone). */
  changed(files: { rel: string; stamp: string | null }[]): void {
    const s = this.session()
    if (!s.folder) return
    for (const f of files) {
      if (!indexable(f.rel)) continue
      if (f.stamp === null) {
        this.queue = this.queue.filter((q) => q !== f.rel)
        if (isSvg(f.rel)) dropRender(s, f.rel)
        else dropIndex(s, f.rel)
      } else this.add(f.rel)
    }
    this.kick()
  }

  stop(): void {
    this.stopped = true
    this.queue = []
  }

  private add(rel: string): void {
    if (this.queue.includes(rel)) return
    this.queue.push(rel)
    this.total++
  }

  private kick(): void {
    if (this.running || this.stopped) return
    if (!this.queue.length) {
      this.done = this.total = 0
      return
    }
    this.running = true
    this.progress(this.done, this.total)
    void this.loop()
  }

  private async loop(): Promise<void> {
    while (this.queue.length && !this.stopped) {
      const rel = this.queue.shift()!
      try {
        const s = this.session()
        const path = resolveIn(s.folder!, rel)
        const st = statSync(path, { throwIfNoEntry: false })
        if (st && isSvg(rel)) await ensureRender(s, rel, path)
        else if (st && st.size <= MAX_BYTES && !indexFresh(s, rel, path)) {
          const pdf = studyKind(rel) === 'office' ? await toPdf(path) : path
          const pages = await pdfPages(pdf)
          // The file changed while it was read: it is queued again by the watcher.
          if (!this.stopped && stamp(path)) writeIndex(s, rel, pages)
        }
      } catch (err) {
        console.warn('[study] index failed:', rel, (err as Error).message)
      }
      this.done++
      this.progress(this.done, this.total)
    }
    this.running = false
    this.done = this.total = 0
    this.progress(0, 0)
  }
}

/** A short line around a hit, on one line */
function snippet(text: string, at: number, len: number): string {
  const from = Math.max(0, at - BEFORE)
  const to = Math.min(text.length, at + len + AFTER)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`
}

/**
 * Find text across a study page's files: PDF / Office pages through the index, Markdown, code and
 * text files directly. Case-insensitive; at most a few hits per page or file.
 */
export function search(s: AppSession, query: string): StudySearchHit[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2) return []
  const root = studyRoot(s)
  const hits: StudySearchHit[] = []
  const files = s.folder ? walkFiles(root, s.cwd, MAX_TEXT_FILES) : [s.doc!.slice(root.length + 1)]
  for (const rel of files) {
    if (hits.length >= MAX_HITS) break
    const kind = studyKind(rel)
    if (kind === 'pdf' || kind === 'office') {
      const dir = s.folder ? join(s.cwd, TEXT_DIR, ...rel.split('/')) : join(s.cwd, TEXT_DIR)
      if (!existsSync(dir)) continue
      for (let p = 1; hits.length < MAX_HITS; p++) {
        const f = join(dir, pageFile(p))
        if (!existsSync(f)) break
        const text = readFileSync(f, 'utf8')
        const low = text.toLowerCase()
        let at = low.indexOf(q)
        for (let n = 0; at >= 0 && n < 3; n++, at = low.indexOf(q, at + q.length))
          hits.push({ rel, page: p, line: 0, text: snippet(text, at, q.length) })
      }
    } else if (kind === 'md' || kind === 'code') {
      const path = resolveIn(root, rel)
      const st = statSync(path, { throwIfNoEntry: false })
      if (!st || st.size > MAX_TEXT_BYTES) continue
      const lines = readFileSync(path, 'utf8').split('\n')
      let n = 0
      for (let i = 0; i < lines.length && n < 5 && hits.length < MAX_HITS; i++) {
        const at = lines[i].toLowerCase().indexOf(q)
        if (at < 0) continue
        hits.push({ rel, page: 0, line: i + 1, text: snippet(lines[i], at, q.length) })
        n++
      }
    }
  }
  return hits
}
