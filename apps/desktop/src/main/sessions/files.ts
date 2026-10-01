import { copyFileSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import type { SessionFile } from '../../shared/types'

/** How deep into a session folder the file list looks */
const MAX_DEPTH = 3
const MAX_FILES = 200

/** Whether `p` is inside `dir` (not the folder itself). */
export function inside(dir: string, p: string): boolean {
  const r = relative(dir, p)
  return !!r && !r.startsWith('..') && !isAbsolute(r)
}

/**
 * The files a chat or study session made in its own folder, newest first. Hidden entries (the
 * study text index in .text/, dotfiles) are left out.
 */
export function listFiles(dir: string): SessionFile[] {
  const out: SessionFile[] = []
  const walk = (d: string, depth: number): void => {
    let names: string[]
    try {
      names = readdirSync(d)
    } catch {
      return
    }
    for (const n of names) {
      if (n.startsWith('.') || out.length >= MAX_FILES) continue
      const p = join(d, n)
      const st = statSync(p, { throwIfNoEntry: false })
      if (!st) continue
      if (st.isDirectory()) {
        if (depth < MAX_DEPTH) walk(p, depth + 1)
      } else if (st.isFile())
        out.push({ path: p, name: relative(dir, p), size: st.size, mtime: st.mtimeMs })
    }
  }
  walk(dir, 1)
  return out.sort((a, b) => b.mtime - a.mtime)
}

export function copyOut(from: string, to: string): void {
  copyFileSync(from, to)
}
