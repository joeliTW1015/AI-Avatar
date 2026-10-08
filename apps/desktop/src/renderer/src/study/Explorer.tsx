import { useEffect, useMemo, useState } from 'react'
import type { StudyEntry, StudyFileKind } from '../../../shared/types'
import { errText } from '../hud/tabs'
import { useStore } from '../store/store'

/** Small type marks in the tree (mono, DBH-label style) */
const MARK: Record<Exclude<StudyFileKind, null>, string> = {
  pdf: 'PDF',
  md: 'MD',
  code: '{ }',
  image: 'IMG',
  office: 'DOC'
}

/** The drag payload of a file dragged from the tree onto a reader group */
export const TREE_DRAG = 'application/x-study-file'

/**
 * The studied folder as a tree (VS Code's explorer): folders load when expanded and reload when
 * the watcher reports a change in them. Click opens a file as a preview tab, double-click keeps
 * it; files the reader can't show open in their default app.
 */
export function Explorer({
  page,
  title,
  open,
  active,
  changed,
  office,
  indexing,
  onToggle,
  onOpen
}: {
  page: string
  title: string
  /** Expanded folders */
  open: string[]
  /** The focused group's file */
  active: string
  /** Folders that changed on disk ('*' = all), bumped with `rev` */
  changed: { rev: number; dirs: string[] }
  /** LibreOffice is there: Office files open as PDFs */
  office: boolean
  /** Background indexing of the folder's pages */
  indexing: { done: number; total: number }
  onToggle: (dir: string) => void
  onOpen: (rel: string, pin: boolean) => void
}): React.JSX.Element {
  const [entries, setEntries] = useState<Record<string, StudyEntry[]>>({})
  const [error, setError] = useState<string | null>(null)
  const openSet = useMemo(() => new Set(open), [open])

  // The root and every expanded folder; again for folders that changed on disk.
  useEffect(() => {
    let live = true
    const all = changed.dirs.includes('*')
    const want = ['', ...open].filter((d) => !(d in entries) || all || changed.dirs.includes(d))
    for (const dir of want)
      window.api
        .studyList(page, dir)
        .then((list) => {
          if (!live) return
          setEntries((e) => ({ ...e, [dir]: list }))
          if (!dir) setError(null)
        })
        .catch((err) => {
          if (!live) return
          // A folder that is gone just disappears from the tree.
          setEntries((e) => {
            const next = { ...e }
            delete next[dir]
            return next
          })
          if (!dir) setError(errText(err))
        })
    return () => {
      live = false
    }
    // `entries` is only read to skip folders already listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, open, changed])

  const rows = useMemo(() => {
    const out: { e: StudyEntry; depth: number }[] = []
    const walk = (dir: string, depth: number): void => {
      for (const e of entries[dir] ?? []) {
        out.push({ e, depth })
        if (e.dir && openSet.has(e.rel)) walk(e.rel, depth + 1)
      }
    }
    walk('', 0)
    return out
  }, [entries, openSet])

  const external = (rel: string): void =>
    void window.api
      .studyOpenExternal(page, rel)
      .catch((err) =>
        useStore.getState().pushToast({ label: 'STUDY', detail: errText(err), tone: 'warn' })
      )

  return (
    <div className="explorer">
      <div className="explorer-head label" title={title}>
        <span className="explorer-title">{title}</span>
        {indexing.total > 0 && (
          <span
            className="explorer-indexing"
            title="Reading the text of the folder's PDF and Office pages, for search and the tutor"
          >
            Indexing {indexing.done}/{indexing.total}
          </span>
        )}
      </div>
      {error && <div className="reader-error">{error}</div>}
      {!error && !entries[''] && <div className="reader-empty">Loading…</div>}
      {entries['']?.length === 0 && <div className="reader-empty">This folder is empty.</div>}
      {rows.map(({ e, depth }) => {
        const readable = !e.dir && e.kind !== null && (e.kind !== 'office' || office)
        return (
          <button
            key={e.rel}
            className="tree-row"
            data-dir={e.dir ? '1' : '0'}
            data-off={!e.dir && !readable ? '1' : '0'}
            aria-current={e.rel === active ? 'true' : undefined}
            style={{ paddingLeft: 8 + depth * 14 }}
            title={
              e.dir
                ? e.rel
                : readable
                  ? `${e.rel}\nClick: preview · double-click: keep open · drag to a side`
                  : `${e.rel}\nOpens in its default app`
            }
            draggable={readable}
            onDragStart={(ev) => {
              ev.dataTransfer.setData(TREE_DRAG, e.rel)
              ev.dataTransfer.effectAllowed = 'copy'
            }}
            onClick={() => (e.dir ? onToggle(e.rel) : readable ? onOpen(e.rel, false) : undefined)}
            onDoubleClick={() =>
              e.dir ? undefined : readable ? onOpen(e.rel, true) : external(e.rel)
            }
          >
            <span className="tree-twist" aria-hidden="true">
              {e.dir ? (openSet.has(e.rel) ? '▾' : '▸') : ''}
            </span>
            {!e.dir && <span className="tree-kind">{e.kind ? MARK[e.kind] : '·'}</span>}
            <span className="tree-name">{e.name}</span>
            {!!e.marks?.notes && (
              <span
                className="tree-dot"
                title={`${e.marks.notes} highlight${e.marks.notes > 1 ? 's' : ''} / bookmark${e.marks.notes > 1 ? 's' : ''}`}
              />
            )}
            {!!e.marks?.read && (
              <span
                className="tree-read"
                style={{ width: `${Math.round(e.marks.read * 100)}%` }}
                aria-hidden="true"
              />
            )}
          </button>
        )
      })}
    </div>
  )
}
