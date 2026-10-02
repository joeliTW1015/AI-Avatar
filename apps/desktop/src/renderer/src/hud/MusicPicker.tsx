import { useEffect, useMemo, useRef, useState } from 'react'
import type { MusicLibrary, MusicTrack } from '../../../shared/types'
import { useStore } from '../store/store'
import { errText } from './tabs'

type Hit = MusicTrack & { score: number }

const parentOf = (id: string): string => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '')

/** "Album - Chopin： Nocturnes" → "Chopin： Nocturnes" (same rule as main's folderName) */
const shortName = (seg: string): string => seg.replace(/^(album|專輯)\s*[-–—:：]\s*/i, '')

const where = (t: MusicTrack): string =>
  t.folder ? t.folder.split('/').map(shortName).join(' / ') : t.category || 'Library'

function fail(err: unknown): void {
  useStore.getState().pushToast({ label: 'MUSIC', detail: errText(err), tone: 'alert' })
}

/**
 * Pick what to play: fuzzy search over titles, artists and albums, or browse the library's
 * folders (play a whole folder, or one track — the rest of its album follows).
 */
export function MusicPicker({
  onClose,
  extras
}: {
  onClose: () => void
  /** Extra controls beside the search box (replay, shuffle) */
  extras?: React.ReactNode
}): React.JSX.Element {
  const current = useStore((s) => s.music?.track?.id)
  const [lib, setLib] = useState<MusicLibrary | null>(null)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  // The folders of what is playing start open.
  const [open, setOpen] = useState<Set<string>>(() => {
    const parts = (useStore.getState().music?.track?.id ?? '').split('/').slice(0, -1)
    return new Set(parts.map((_, i) => parts.slice(0, i + 1).join('/')))
  })
  const box = useRef<HTMLDivElement>(null)

  const load = (): void =>
    void window.api
      .musicLibrary()
      .then(setLib)
      .catch((err) => fail(err))
  useEffect(load, [])

  // Fuzzy search as the user types (a short pause first).
  useEffect(() => {
    const q = query.trim()
    if (!q) return
    const t = setTimeout(
      () =>
        void window.api
          .musicSearch(q)
          .then(setHits)
          .catch((err) => fail(err)),
      140
    )
    return () => clearTimeout(t)
  }, [query])

  // Esc and clicks outside close it (Esc never reaches the app's interrupt shortcut).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Element | null
      if (box.current && t && !box.current.contains(t) && !t.closest('.music-pick-btn')) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onDown, true)
    }
  }, [onClose])

  const play = (req: { track?: string; folder?: string }): void =>
    void window.api.musicPlay(req).catch((err) => fail(err))

  // Folder rows visible under the open ones, each followed by its own tracks when open.
  const rows = useMemo(() => {
    if (!lib) return []
    const out: (
      | { kind: 'folder'; path: string; name: string; depth: number; count: number }
      | { kind: 'track'; t: MusicTrack; depth: number }
    )[] = []
    const byParent = new Map<string, MusicTrack[]>()
    for (const t of lib.tracks) {
      const p = parentOf(t.id)
      byParent.set(p, [...(byParent.get(p) ?? []), t])
    }
    const sortTracks = (a: MusicTrack, b: MusicTrack): number =>
      (a.no ?? 999) - (b.no ?? 999) || a.title.localeCompare(b.title)
    for (const t of (byParent.get('') ?? []).sort(sortTracks))
      out.push({ kind: 'track', t, depth: 0 })
    for (const f of lib.folders) {
      const parents = f.path.split('/').slice(0, -1)
      const visible = parents.every((_, i) => open.has(parents.slice(0, i + 1).join('/')))
      if (!visible) continue
      out.push({ kind: 'folder', ...f })
      if (open.has(f.path))
        for (const t of (byParent.get(f.path) ?? []).sort(sortTracks))
          out.push({ kind: 'track', t, depth: f.depth + 1 })
    }
    return out
  }, [lib, open])

  const toggle = (path: string): void =>
    setOpen((o) => {
      const n = new Set(o)
      if (n.has(path)) n.delete(path)
      else n.add(path)
      return n
    })

  const searching = query.trim() !== ''
  return (
    <div className="music-picker" ref={box} role="dialog" aria-label="Music library">
      <div className="music-picker-head">
        <input
          className="music-picker-search"
          autoFocus
          placeholder="Search titles, artists, albums…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {extras}
      </div>
      <div className="music-picker-body">
        {!lib && <div className="music-picker-empty label">Loading…</div>}
        {lib && !lib.tracks.length && (
          <div className="music-picker-empty">The library is empty. Add music to {lib.folder}.</div>
        )}
        {searching &&
          (hits && !hits.length ? (
            <div className="music-picker-empty">Nothing matches “{query.trim()}”.</div>
          ) : (
            hits?.map((h) => (
              <button
                key={h.id}
                className="music-pick-track"
                data-current={h.id === current ? '1' : undefined}
                onClick={() => play({ track: h.id })}
                title={h.id}
              >
                <span className="music-pick-title">{h.title}</span>
                <span className="music-pick-where">{where(h)}</span>
              </button>
            ))
          ))}
        {!searching &&
          rows.map((r) =>
            r.kind === 'folder' ? (
              <div
                key={`f:${r.path}`}
                className="music-pick-folder"
                style={{ paddingLeft: 8 + r.depth * 14 }}
              >
                <button
                  className="music-pick-toggle"
                  aria-expanded={open.has(r.path)}
                  onClick={() => toggle(r.path)}
                  title={r.path}
                >
                  <span className="music-pick-caret" aria-hidden="true">
                    {open.has(r.path) ? '▾' : '▸'}
                  </span>
                  <span className="music-pick-name">{r.name}</span>
                  <span className="music-pick-count">{r.count}</span>
                </button>
                <button
                  className="btn-quiet music-pick-all"
                  onClick={() => play({ folder: r.path })}
                  title={`Play all of ${r.name}`}
                >
                  Play all
                </button>
              </div>
            ) : (
              <button
                key={`t:${r.t.id}`}
                className="music-pick-track"
                data-current={r.t.id === current ? '1' : undefined}
                style={{ paddingLeft: 22 + r.depth * 14 }}
                onClick={() => play({ track: r.t.id })}
                title={r.t.id}
              >
                <span className="music-pick-title">
                  {r.t.no !== undefined && <span className="music-pick-no">{r.t.no}</span>}
                  {r.t.title}
                </span>
              </button>
            )
          )}
      </div>
      <div className="music-picker-foot">
        <span className="label">{lib ? `${lib.tracks.length} tracks` : ''}</span>
        <button className="btn-quiet" onClick={load} title="Read the music folder again">
          Rescan
        </button>
        <button
          className="btn-quiet"
          onClick={() => void window.api.musicOpenFolder()}
          title={lib?.folder}
        >
          Open folder
        </button>
      </div>
    </div>
  )
}
