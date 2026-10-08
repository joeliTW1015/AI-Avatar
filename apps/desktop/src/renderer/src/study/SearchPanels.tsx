import { useEffect, useMemo, useRef, useState } from 'react'
import type { StudySearchHit } from '../../../shared/types'
import { studyKind } from '../../../shared/studyFiles'
import { errText } from '../hud/tabs'
import { fileScore } from './fuzzy'

/** The query's matches in a snippet, marked */
function Marked({ text, query }: { text: string; query: string }): React.JSX.Element {
  const q = query.trim().toLowerCase()
  if (!q) return <>{text}</>
  const parts: React.ReactNode[] = []
  const low = text.toLowerCase()
  let from = 0
  for (let at = low.indexOf(q); at >= 0; at = low.indexOf(q, from)) {
    parts.push(text.slice(from, at), <mark key={at}>{text.slice(at, at + q.length)}</mark>)
    from = at + q.length
  }
  parts.push(text.slice(from))
  return <>{parts}</>
}

/**
 * The Search sidebar (Ctrl+Shift+F): text across the whole folder — PDF / Office pages through the
 * page-text index, Markdown, code and text files directly — grouped by file. A hit opens the file
 * at that page or line.
 */
export function SearchPanel({
  page,
  focusRev,
  rev,
  onPick
}: {
  page: string
  /** Bumped to put the cursor in the box (the shortcut was pressed again) */
  focusRev: number
  /** Bumped when files changed on disk (the results are looked up again) */
  rev: number
  onPick: (hit: StudySearchHit, query: string) => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ q: string; hits: StudySearchHit[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [focusRev])

  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) return
    const t = setTimeout(
      () =>
        void window.api
          .studySearch(page, q)
          .then((hits) => {
            setResult({ q, hits })
            setError(null)
          })
          .catch((err) => setError(errText(err))),
      250
    )
    return () => clearTimeout(t)
  }, [query, page, rev])

  const shown = query.trim().length >= 2 ? result : null
  const groups = useMemo(() => {
    const m = new Map<string, StudySearchHit[]>()
    for (const h of shown?.hits ?? []) m.set(h.rel, [...(m.get(h.rel) ?? []), h])
    return [...m.entries()]
  }, [shown])

  return (
    <div className="search-panel">
      <input
        ref={input}
        className="reader-find search-input"
        placeholder="Search the folder"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && shown?.hits[0]) onPick(shown.hits[0], shown.q)
        }}
      />
      {error && <div className="reader-error">{error}</div>}
      {shown && (
        <div className="search-count label">
          {shown.hits.length
            ? `${shown.hits.length}${shown.hits.length >= 300 ? '+' : ''} results · ${groups.length} files`
            : 'No results'}
        </div>
      )}
      {!shown && (
        <div className="reader-empty">
          PDF and Office pages are searched through their page text (indexed in the background);
          Markdown, code and text files directly.
        </div>
      )}
      {groups.map(([rel, hits]) => (
        <div key={rel} className="search-group">
          <div className="search-file" title={rel}>
            <span className="search-file-name">{rel.slice(rel.lastIndexOf('/') + 1)}</span>
            <span className="search-file-dir">
              {rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''}
            </span>
          </div>
          {hits.map((h, i) => (
            <button key={i} className="search-hit" onClick={() => onPick(h, shown!.q)}>
              <span className="search-where">{h.page ? `p.${h.page}` : `L${h.line}`}</span>
              <span className="search-text">
                <Marked text={h.text} query={shown!.q} />
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

/** Quick open (Ctrl+K): type part of a file name, Enter opens it. */
export function QuickOpen({
  page,
  office,
  onOpen,
  onClose
}: {
  page: string
  office: boolean
  onOpen: (rel: string) => void
  onClose: () => void
}): React.JSX.Element {
  const [files, setFiles] = useState<string[] | null>(null)
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.api
      .studyFiles(page)
      .then(setFiles)
      .catch(() => setFiles([]))
  }, [page])

  // Clicks outside close it.
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [onClose])

  const list = useMemo(() => {
    const readable = (files ?? []).filter((f) => {
      const k = studyKind(f)
      return k && (k !== 'office' || office)
    })
    if (!query.trim()) return readable.slice(0, 60)
    return readable
      .map((f) => ({ f, s: fileScore(query, f) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 60)
      .map((x) => x.f)
  }, [files, query, office])
  const cur = Math.min(sel, Math.max(0, list.length - 1))

  return (
    <div className="quick-open" ref={box} role="dialog" aria-label="Open a file">
      <input
        className="quick-input"
        autoFocus
        placeholder="Open a file by name"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setSel(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setSel(Math.min(cur + 1, list.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setSel(Math.max(cur - 1, 0))
          } else if (e.key === 'Enter' && list[cur]) onOpen(list[cur])
          else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
          }
        }}
      />
      <div className="quick-list">
        {files === null && <div className="reader-empty">Loading…</div>}
        {files && !list.length && <div className="reader-empty">No matching file.</div>}
        {list.map((f, i) => (
          <button
            key={f}
            className="quick-item"
            aria-selected={i === cur}
            onMouseEnter={() => setSel(i)}
            onClick={() => onOpen(f)}
          >
            <span className="quick-name">{f.slice(f.lastIndexOf('/') + 1)}</span>
            <span className="quick-dir">
              {f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
