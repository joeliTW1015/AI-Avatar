import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { basename, extname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import type {
  AppSettings,
  MusicAction,
  MusicFolder,
  MusicLibrary,
  MusicMode,
  MusicState,
  MusicTrack
} from '../shared/types'

const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm'
}

/** A file (or a byte range of it) as a web stream */
const stream = (file: string, start?: number, end?: number): ReadableStream =>
  Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream

const AUDIO = new Set(['.mp3', '.ogg', '.oga', '.m4a', '.aac', '.flac', '.wav', '.opus', '.webm'])
/** Folders deeper than this are not scanned (a library, not a disk) */
const MAX_DEPTH = 4
const MAX_TRACKS = 5000

/** Lower-case, punctuation and separators to spaces, full-width to half-width */
export function norm(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_\-.,;:!?'"()[\]{}&+/\\|~`@#$%^*=<>，。、！？：；「」『』（）《》〈〉…·]+/g, ' ')
    .trim()
}

/** A folder's own name for people: "Album - Chopin： Nocturnes" → "Chopin： Nocturnes" */
export const folderName = (seg: string): string => seg.replace(/^(album|專輯)\s*[-–—:：]\s*/i, '')

/** "01 Chopin： Nocturne No. 1" → 1 and "Chopin： Nocturne No. 1" */
function splitNumber(name: string): { no?: number; title: string } {
  const m = /^(\d{1,3})(?:\s*[-.]\s*|\s+)(?=\S)/.exec(name)
  return m ? { no: Number(m[1]), title: name.slice(m[0].length) } : { title: name }
}

const isCjk = (s: string): boolean => /[぀-ヿ㐀-鿿가-힯]/.test(s)

/** Edit distance (Levenshtein), for typos in a word */
function distance(a: string, b: string): number {
  if (a === b) return 0
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}

/** The query's letters appear in order in the text ("gymnop1" → "gymnopedie no 1") */
function subsequence(q: string, text: string): boolean {
  let i = 0
  for (const c of text) if (c === q[i]) i++
  return i === q.length
}

const bigrams = (s: string): Set<string> => {
  const t = s.replace(/\s+/g, '')
  const out = new Set<string>()
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
  if (t.length === 1) out.add(t)
  return out
}

/**
 * How well a query matches a track, 0…1: the whole query inside the title scores highest, then
 * each word on its own (prefix, inside, or within a typo or two), then letters in order; CJK
 * text by shared character pairs. The category counts a little less than the title.
 */
export function score(query: string, t: MusicTrack): number {
  const q = norm(query)
  if (!q) return 0
  const title = norm(t.title)
  const cat = norm(t.category)
  // Artist / album folders ("Chopin", "Nocturnes") count between the title and the category.
  const folder = norm(t.folder.split('/').map(folderName).join(' '))
  const all = `${title} ${folder} ${cat}`
  if (title === q) return 1
  if (cat === q) return 0.9
  if (title.includes(q)) return 0.85 + 0.1 * (q.length / title.length)
  if (folder.includes(q)) return 0.8
  if (cat.includes(q)) return 0.75
  if (isCjk(q)) {
    const a = bigrams(q)
    const b = bigrams(all)
    let shared = 0
    for (const g of a) if (b.has(g)) shared++
    return a.size ? 0.7 * (shared / a.size) : 0
  }
  const words = all.split(' ').filter(Boolean)
  const parts = q.split(' ').filter(Boolean)
  let sum = 0
  for (const p of parts) {
    let best = 0
    for (const w of words) {
      if (w === p) best = Math.max(best, 1)
      else if (w.startsWith(p)) best = Math.max(best, 0.85)
      else if (w.includes(p) && p.length >= 3) best = Math.max(best, 0.7)
      else if (p.length >= 4) {
        const d = distance(p, w.slice(0, p.length + 1))
        const ratio = 1 - d / Math.max(p.length, w.length)
        if (d <= Math.max(1, Math.floor(p.length / 4))) best = Math.max(best, 0.55 + 0.2 * ratio)
      }
    }
    sum += best
  }
  let s = 0.75 * (sum / parts.length)
  if (s < 0.3 && subsequence(q.replace(/ /g, ''), all.replace(/ /g, ''))) s = 0.35
  // "mahler 5" means Symphony No. 5, not a fifth movement elsewhere.
  const nums = parts.filter((p) => /^\d+$/.test(p))
  if (nums.some((n) => new RegExp(`\\b(no|op|number|nr) ${n}\\b`).test(title))) s += 0.08
  return s
}

/**
 * The music library (one sub-folder per category) and what is playing. Main keeps the queue
 * and position; the main window's player follows `MusicState` and reports when a track ends.
 */
export class MusicService {
  private tracks: MusicTrack[] = []
  private queue: MusicTrack[] = []
  private index = -1
  private playing = false
  private scope = 'Library'
  private nonce = 0
  /** Tracks that failed to play in a row (stop instead of skipping forever) */
  private failures = 0

  constructor(
    private settings: () => AppSettings,
    private save: (patch: Partial<AppSettings['music']>) => void,
    /** The state changed (for every window) */
    private onChange: (s: MusicState) => void
  ) {}

  get folder(): string {
    return this.settings().music.folder
  }

  /** Re-read the library folder. */
  scan(): MusicTrack[] {
    const root = this.folder
    const out: MusicTrack[] = []
    const walk = (dir: string, depth: number): void => {
      let names: string[]
      try {
        names = readdirSync(dir).sort((a, b) => a.localeCompare(b))
      } catch {
        return
      }
      for (const name of names) {
        if (name.startsWith('.') || out.length >= MAX_TRACKS) continue
        const full = join(dir, name)
        let st
        try {
          st = statSync(full)
        } catch {
          continue
        }
        if (st.isDirectory()) {
          if (depth < MAX_DEPTH) walk(full, depth + 1)
        } else if (AUDIO.has(extname(name).toLowerCase())) {
          const parts = relative(root, full).split(sep)
          const { no, title } = splitNumber(basename(name, extname(name)))
          out.push({
            id: parts.join('/'),
            title,
            category: parts.length > 1 ? parts[0] : '',
            folder: parts.slice(1, -1).join('/'),
            ...(no !== undefined ? { no } : {})
          })
        }
      }
    }
    if (existsSync(root)) walk(root, 0)
    this.tracks = out
    return out
  }

  library(): MusicLibrary {
    const tracks = this.scan()
    const counts = new Map<string, number>()
    for (const t of tracks) counts.set(t.category, (counts.get(t.category) ?? 0) + 1)
    // Every folder above a track, with how many tracks it holds (sub-folders included).
    const folders = new Map<string, MusicFolder>()
    for (const t of tracks) {
      const parts = t.id.split('/').slice(0, -1)
      for (let i = 1; i <= parts.length; i++) {
        const path = parts.slice(0, i).join('/')
        const f = folders.get(path)
        if (f) f.count++
        else folders.set(path, { path, name: folderName(parts[i - 1]), depth: i - 1, count: 1 })
      }
    }
    return {
      folder: this.folder,
      categories: [...counts].map(([name, count]) => ({ name, count })),
      folders: [...folders.values()].sort((a, b) => a.path.localeCompare(b.path)),
      tracks
    }
  }

  /** Tracks under a folder path, in album order (folder, then track number, then title) */
  private inFolder(path: string): MusicTrack[] {
    const p = path.replace(/^\/+|\/+$/g, '')
    return this.tracks
      .filter((t) => t.id.startsWith(`${p}/`))
      .sort(
        (a, b) =>
          a.id
            .slice(0, a.id.lastIndexOf('/'))
            .localeCompare(b.id.slice(0, b.id.lastIndexOf('/'))) ||
          (a.no ?? 999) - (b.no ?? 999) ||
          a.title.localeCompare(b.title)
      )
  }

  /**
   * The folder (an artist or album, not a whole category) the query names: every word of the
   * query is in the folder's path, and the folder whose own name the query covers best wins
   * ("chopin" → Chopin, "chopin nocturnes" → the Nocturnes album; "chopin nocturne 2" is no
   * folder — "2" is in no folder name — so it stays a track search).
   */
  private matchFolder(query: string): { path: string; fit: number } | undefined {
    const q = norm(query).split(' ').filter(Boolean)
    if (!q.length || q.join('').length < 3) return undefined
    const paths = new Set(
      this.tracks.flatMap((t) => {
        const parts = t.id.split('/').slice(1, -1)
        return parts.map((_, i) => `${t.category}/${parts.slice(0, i + 1).join('/')}`)
      })
    )
    let best: { path: string; fit: number } | undefined
    for (const path of paths) {
      const words = norm(path.split('/').map(folderName).join(' ')).split(' ')
      const own = norm(folderName(path.split('/').pop()!)).split(' ')
      const hit = (w: string, x: string): boolean => x === w || (w.length >= 3 && x.startsWith(w))
      if (!q.every((w) => words.some((x) => hit(w, x)))) continue
      // How much of the folder's own name the query says: "chopin" fits the Chopin folder
      // (1.0) better than the album "Chopin： Nocturnes" (0.5).
      const fit = own.filter((x) => q.some((w) => hit(w, x))).length / own.length
      if (
        fit > 0 &&
        (!best || fit > best.fit || (fit === best.fit && path.length > best.path.length))
      )
        best = { path, fit }
    }
    return best
  }

  /** Best matches for a query, most likely first */
  search(query: string, limit = 5): (MusicTrack & { score: number })[] {
    if (!this.tracks.length) this.scan()
    return this.tracks
      .map((t) => ({ ...t, score: score(query, t) }))
      .filter((t) => t.score >= 0.3)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  }

  /** Categories whose name matches a query (exactly or nearly) */
  private matchCategory(query: string): string | undefined {
    const q = norm(query)
    const cats = [...new Set(this.tracks.map((t) => t.category))].filter(Boolean)
    return (
      cats.find((c) => norm(c) === q) ??
      cats.find((c) => norm(c).startsWith(q) || q.startsWith(norm(c))) ??
      cats.find((c) => q.length >= 4 && distance(q, norm(c)) <= 1)
    )
  }

  state(): MusicState {
    return {
      track: this.queue[this.index] ?? null,
      playing: this.playing,
      mode: this.settings().music.mode,
      scope: this.scope,
      index: Math.max(0, this.index),
      length: this.queue.length,
      nonce: this.nonce
    }
  }

  private emit(): MusicState {
    const s = this.state()
    if (s.track && s.track.id !== this.settings().music.last) this.save({ last: s.track.id })
    this.onChange(s)
    return s
  }

  private shuffled(list: MusicTrack[], first?: MusicTrack): MusicTrack[] {
    const a = list.filter((t) => t !== first)
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[a[i], a[j]] = [a[j], a[i]]
    }
    return first ? [first, ...a] : a
  }

  /** A track, then the rest of its own folder (its album), else of its category */
  private startFrom(t: MusicTrack): MusicState {
    const dir = t.id.slice(0, t.id.lastIndexOf('/'))
    if (t.folder) return this.start(this.inFolder(dir), folderName(dir.split('/').pop()!), t)
    const same = this.tracks.filter((x) => x.category === t.category)
    return this.start(same, t.category || 'Library', t)
  }

  private start(list: MusicTrack[], scope: string, first?: MusicTrack): MusicState {
    if (!list.length) throw new Error('No music found')
    const mode = this.settings().music.mode
    this.queue = mode === 'shuffle' ? this.shuffled(list, first) : list
    this.index = first ? this.queue.indexOf(first) : 0
    this.scope = scope
    this.playing = true
    this.failures = 0
    this.nonce++
    return this.emit()
  }

  /**
   * Play a track (library path), the best match for a query, or a category; with nothing
   * given, resume — or start the whole library.
   */
  play(req: {
    track?: string
    query?: string
    category?: string
    folder?: string
    mode?: MusicMode
  }): MusicState {
    this.scan()
    if (req.mode) this.save({ mode: req.mode })
    if (req.track) {
      const t = this.tracks.find((x) => x.id === req.track)
      if (!t) throw new Error(`No such track: ${req.track}`)
      return this.startFrom(t)
    }
    if (req.folder) {
      const list = this.inFolder(req.folder)
      if (!list.length) throw new Error(`No tracks in folder "${req.folder}"`)
      return this.start(list, folderName(req.folder.split('/').pop() ?? req.folder))
    }
    const cat = req.category ? this.matchCategory(req.category) : undefined
    if (req.category && !cat) {
      const known = [...new Set(this.tracks.map((t) => t.category))].filter(Boolean)
      throw new Error(`No category "${req.category}". Categories: ${known.join(', ') || 'none'}`)
    }
    if (req.query) {
      const pool = cat ? this.tracks.filter((t) => t.category === cat) : this.tracks
      const asCat = !cat ? this.matchCategory(req.query) : undefined
      if (asCat)
        return this.start(
          this.tracks.filter((t) => t.category === asCat),
          asCat
        )
      const hits = pool
        .map((t) => ({ t, s: score(req.query!, t) }))
        .filter((x) => x.s >= 0.3)
        .sort((a, b) => b.s - a.s)
      // An artist or album named outright ("Mahler", "Nocturnes") plays that folder, unless a
      // track title matches better.
      // A query that is exactly a folder's name ("chopin") wins even though titles mention it too.
      const asFolder = !cat ? this.matchFolder(req.query) : undefined
      if (asFolder && (asFolder.fit === 1 || !hits.length || hits[0].s < 0.85))
        return this.start(this.inFolder(asFolder.path), folderName(asFolder.path.split('/').pop()!))
      if (!hits.length) throw new Error(`Nothing matches "${req.query}"`)
      return this.startFrom(hits[0].t)
    }
    if (cat)
      return this.start(
        this.tracks.filter((t) => t.category === cat),
        cat
      )
    if (this.queue[this.index] && !this.playing) return this.control('resume')
    if (this.queue[this.index]) return this.state()
    const last = this.tracks.find((t) => t.id === this.settings().music.last)
    return this.start(
      this.tracks,
      'Library',
      this.settings().music.mode === 'order' ? last : undefined
    )
  }

  control(action: MusicAction): MusicState {
    const has = !!this.queue[this.index]
    switch (action) {
      case 'pause':
        this.playing = false
        break
      case 'resume':
        if (!has) return this.play({})
        this.playing = true
        break
      case 'toggle':
        return this.control(this.playing ? 'pause' : 'resume')
      case 'replay':
        if (!has) return this.play({})
        this.playing = true
        this.nonce++
        break
      case 'next':
      case 'previous': {
        if (!has) return this.play({})
        const n = this.queue.length
        this.index = (this.index + (action === 'next' ? 1 : n - 1)) % n
        if (action === 'next' && this.index === 0 && this.settings().music.mode === 'shuffle') {
          // A new round: reshuffle, without repeating the track that just ended.
          const lastPlayed = this.queue[n - 1]
          this.queue = this.shuffled(this.queue)
          if (n > 1 && this.queue[0] === lastPlayed) this.queue.push(this.queue.shift()!)
        }
        this.playing = true
        this.nonce++
        break
      }
      case 'stop':
        this.playing = false
        this.queue = []
        this.index = -1
        this.nonce++
        break
    }
    return this.emit()
  }

  /** The player finished the track (or could not play it): go on to the next. */
  ended(failed = false): void {
    if (!this.playing) return
    this.failures = failed ? this.failures + 1 : 0
    if (this.failures >= Math.min(5, this.queue.length)) {
      console.error('[music] tracks keep failing; stopping')
      this.playing = false
      this.emit()
      return
    }
    this.control('next')
  }

  setMode(mode: MusicMode): MusicState {
    this.save({ mode })
    const cur = this.queue[this.index]
    if (cur && this.queue.length > 1) {
      // Keep the current track; reorder the rest.
      const order = new Map(this.tracks.map((t, i) => [t.id, i]))
      const base = [...this.queue].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
      this.queue = mode === 'shuffle' ? this.shuffled(base, cur) : base
      this.index = this.queue.indexOf(cur)
    }
    // Settings save asynchronously; report the new mode now.
    return { ...this.emit(), mode }
  }

  ensureFolder(): string {
    mkdirSync(this.folder, { recursive: true })
    return this.folder
  }

  /**
   * music://track/<library path>: files inside the library only, with byte ranges (206) so the
   * player can seek — a plain file fetch answers every request with the whole file, which
   * Chromium treats as unseekable.
   */
  async serve(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const root = this.folder
    const file = join(root, normalize(decodeURIComponent(url.pathname)))
    const r = relative(root, file)
    if (!r || r.startsWith('..') || isAbsolute(r)) return new Response('Forbidden', { status: 403 })
    let size: number
    try {
      const st = statSync(file)
      if (!st.isFile()) throw new Error('not a file')
      size = st.size
    } catch {
      return new Response('Not found', { status: 404 })
    }
    const headers = new Headers({
      'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'accept-ranges': 'bytes',
      // The page plays it through Web Audio, which hears only silence from another origin's
      // media unless that origin allows it.
      'access-control-allow-origin': '*'
    })
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '')
    if (!range || (!range[1] && !range[2])) {
      headers.set('content-length', String(size))
      return new Response(stream(file), { status: 200, headers })
    }
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
    let end = range[1] && range[2] ? Number(range[2]) : size - 1
    end = Math.min(end, size - 1)
    if (start > end || start >= size) {
      headers.set('content-range', `bytes */${size}`)
      return new Response(null, { status: 416, headers })
    }
    start = Math.max(0, start)
    headers.set('content-range', `bytes ${start}-${end}/${size}`)
    headers.set('content-length', String(end - start + 1))
    return new Response(stream(file, start, end), { status: 206, headers })
  }
}
