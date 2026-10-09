import { useCallback, useEffect, useRef, useState } from 'react'
import type { StudyLayout, StudySide, StudyWorkspace, TabInfo } from '../../../shared/types'
import { studyKind } from '../../../shared/studyFiles'
import { ask } from './ask'
import { StudyViewSwitch } from './StudyViewSwitch'
import { activePage, useStore } from '../store/store'
import { errText } from '../hud/tabs'
import { DocView } from './DocView'
import { Explorer, TREE_DRAG } from './Explorer'
import { Icon, type IconName } from './icons'
import { QuickOpen, SearchPanel } from './SearchPanels'
import {
  cleanLayout,
  closeFile,
  moveFile,
  openFile,
  openFiles,
  pinFile,
  renameFile,
  toggleSplit
} from './layout'

/** The drag payload of a file tab dragged to the other side */
const TAB_DRAG = 'application/x-study-tab'
const SIDES: { id: StudySide; icon: IconName; title: string }[] = [
  { id: 'files', icon: 'folder', title: 'Files (Ctrl+B)' },
  { id: 'search', icon: 'search', title: 'Search the folder (Ctrl+Shift+F)' },
  { id: 'outline', icon: 'outline', title: 'Outline of the focused file' },
  { id: 'marks', icon: 'bookmark', title: 'Bookmarks of the focused file' },
  { id: 'notes', icon: 'notes', title: 'Highlights and notes of the focused file' }
]

const baseName = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1)

/** The study page's reader — shown in place of the stage on study pages. */
export function StudyReader(): React.JSX.Element | null {
  const page = useStore(activePage)
  const view = useStore((s) => s.studyView)
  if (page?.mode !== 'study' || view === 'chat') return null
  return <Workspace key={page.id} page={page} />
}

type Pos = { rel: string; page: number; pages: number }
/** Go to a place in a file once it is open (a search hit) */
export type Jump = { rel: string; page: number; line: number; query: string; n: number }

/**
 * A study page's reader, VS Code style: the folder's file tree (or the outline, bookmarks and notes
 * of the focused file) on the left, one or two groups of file tabs on the right. It follows the
 * disk: the tree, open files and their tabs change when files are added, edited, moved or deleted
 * elsewhere.
 */
function Workspace({ page }: { page: TabInfo }): React.JSX.Element {
  const who = useStore((s) => s.characterName)
  const [ws, setWs] = useState<StudyWorkspace | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [layout, setLayout] = useState<StudyLayout | null>(null)
  /** Reload counters of files changed on disk (also flags their tab UPDATED) */
  const [rev, setRev] = useState<Record<string, number>>({})
  const [missing, setMissing] = useState<Record<string, boolean>>({})
  const [tree, setTree] = useState<{ rev: number; dirs: string[] }>({ rev: 0, dirs: [] })
  const [pos, setPos] = useState<Record<number, Pos>>({})
  const [sideEl, setSideEl] = useState<HTMLDivElement | null>(null)
  const [menu, setMenu] = useState<null | 'quiz' | 'export'>(null)
  const [drop, setDrop] = useState<number | null>(null)
  const [splitAt, setSplitAt] = useState<number | null>(null)
  const [indexing, setIndexing] = useState({ done: 0, total: 0 })
  const [quick, setQuick] = useState(false)
  const [searchFocus, setSearchFocus] = useState(0)
  const [jump, setJump] = useState<Jump | null>(null)
  const groupsEl = useRef<HTMLDivElement>(null)
  /** The stamp each open file had when it was opened (to tell a change, and follow a move) */
  const stamps = useRef<Record<string, string | null>>({})
  const layoutRef = useRef(layout)
  useEffect(() => {
    layoutRef.current = layout
  })
  const toast = (detail: string, tone: 'info' | 'warn' = 'warn'): void =>
    useStore.getState().pushToast({ label: 'STUDY', detail, tone })

  useEffect(() => {
    let live = true
    window.api
      .studyWorkspace(page.id)
      .then((w) => {
        if (!live) return
        setWs(w)
        const l = cleanLayout(w.layout, w.single)
        setLayout(l)
        // Restored tabs whose file went away while the page was closed.
        return window.api.studyStat(page.id, openFiles(l)).then((st) => {
          if (!live) return
          for (const [rel, s] of Object.entries(st)) if (s) stamps.current[rel] = s
          setMissing(Object.fromEntries(Object.entries(st).map(([rel, s]) => [rel, s === null])))
        })
      })
      .catch((err) => live && setError(errText(err)))
    return () => {
      live = false
      useStore.getState().setStudyFocus(null)
    }
  }, [page.id])

  // The layout is kept with the session (tabs, split, sidebar, expanded folders).
  useEffect(() => {
    if (layout) void window.api.studySaveLayout(page.id, layout).catch(() => {})
  }, [layout, page.id])

  const change = useCallback((fn: (l: StudyLayout) => StudyLayout) => {
    setLayout((l) => (l ? fn(l) : l))
  }, [])

  // Files changed on disk: reload open ones, follow moved ones, flag deleted ones.
  const apply = useCallback(
    async (files: { rel: string; stamp: string | null }[]): Promise<void> => {
      const l = layoutRef.current
      if (!l) return
      const tabs = openFiles(l)
      for (const f of files) {
        if (!tabs.includes(f.rel)) continue
        const known = stamps.current[f.rel]
        if (f.stamp === null) {
          // A move shows up as the old name gone and a new one with the same size and time.
          const to = known
            ? files.find((x) => x.stamp === known && x.rel !== f.rel && !tabs.includes(x.rel))
            : undefined
          if (to) {
            await window.api.studyMoved(page.id, f.rel, to.rel).catch(() => {})
            stamps.current[to.rel] = known
            delete stamps.current[f.rel]
            change((x) => renameFile(x, f.rel, to.rel))
            useStore
              .getState()
              .pushToast({ label: 'STUDY', detail: `Moved: ${f.rel} → ${to.rel}`, tone: 'info' })
          } else setMissing((m) => ({ ...m, [f.rel]: true }))
        } else if (f.stamp !== known) {
          setRev((r) => ({ ...r, [f.rel]: (r[f.rel] ?? 0) + 1 }))
          setMissing((m) => (m[f.rel] ? { ...m, [f.rel]: false } : m))
        }
      }
    },
    [page.id, change]
  )

  // Watch the folder while the reader is shown; catch up on focus (changes a watcher can miss).
  useEffect(() => {
    void window.api.studyWatch(page.id, true).catch(() => {})
    const off = window.api.onStudyChanged((c) => {
      if (c.page !== page.id) return
      if (c.dirs.length) setTree((t) => ({ rev: t.rev + 1, dirs: c.dirs }))
      void apply(c.files)
    })
    // Indexing done: page counts are known, so the tree's reading progress can show.
    let indexed = false
    const offIndex = window.api.onStudyIndexing((x) => {
      if (x.page !== page.id) return
      setIndexing({ done: x.done, total: x.total })
      if (x.total) indexed = true
      else if (indexed) {
        indexed = false
        setTree((t) => ({ rev: t.rev + 1, dirs: ['*'] }))
      }
    })
    const onFocus = (): void => {
      setTree((t) => ({ rev: t.rev + 1, dirs: ['*'] }))
      const l = layoutRef.current
      if (!l) return
      void window.api
        .studyStat(page.id, openFiles(l))
        .then((st) => apply(Object.entries(st).map(([rel, stamp]) => ({ rel, stamp }))))
        .catch(() => {})
    }
    window.addEventListener('focus', onFocus)
    return () => {
      off()
      offIndex()
      window.removeEventListener('focus', onFocus)
      void window.api.studyWatch(page.id, false).catch(() => {})
    }
  }, [page.id, apply])

  // What questions refer to: the focused group's file and page, and the one beside it.
  useEffect(() => {
    if (!layout) return
    const at = (i: number): Pos | null => {
      const g = layout.groups[i]
      if (!g?.active) return null
      const p = pos[i]
      return p?.rel === g.active ? p : { rel: g.active, page: 1, pages: 1 }
    }
    const main = at(layout.focus)
    const beside = layout.groups.length > 1 ? at(1 - layout.focus) : null
    useStore
      .getState()
      .setStudyFocus(
        main ? { ...main, ...(beside && beside.rel !== main.rel ? { beside } : {}) } : null
      )
  }, [layout, pos])

  // Escape closes the Quiz / Export popover.
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setMenu(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [menu])

  // Keys: Ctrl+\ split, Ctrl+B sidebar; Ctrl+W (sent by main) closes the focused file first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        change((l) => ({ ...l, side: 'search' }))
        setSearchFocus((n) => n + 1)
        return
      }
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
      if (e.key === '\\') {
        e.preventDefault()
        change(toggleSplit)
      } else if (e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setQuick(true)
      } else if (e.key.toLowerCase() === 'b') {
        e.preventDefault()
        change((l) => ({ ...l, side: l.side ? null : 'files' }))
      }
    }
    const onClose = (e: Event): void => {
      const l = layoutRef.current
      const g = l?.groups[l.focus]
      if (!l || !g?.active) return
      e.preventDefault()
      change((x) => closeFile(x, x.focus, g.active))
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('study-close-tab', onClose)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('study-close-tab', onClose)
    }
  }, [change])

  const sendQuiz = (
    scope: QuizScope,
    count: number,
    kind: string,
    rel: string,
    pdf: boolean
  ): void => {
    const how =
      '一次只出一題，等我作答後再批改、詳細講解，然後出下一題。全部結束後，把題目、我的答案、正確答案和評語整理存成 quiz.md。'
    const cite = '每題註明出處（檔名和頁碼）。先用 Grep 和頁面文字找出重點，不要把檔案整份讀完。'
    const text =
      scope.kind === 'folder'
        ? `請根據整個資料夾的教材出 ${count} 題${kind}來考我，盡量涵蓋不同檔案的重點。${cite}${how}`
        : scope.kind === 'files'
          ? `請根據這幾份檔案的內容出 ${count} 題${kind}來考我：\n${scope.files.map((f) => `- ${f}`).join('\n')}\n${cite}${how}`
          : `請根據 ${rel}${pdf ? ` 第 ${scope.from}–${scope.to} 頁` : ''}的內容出 ${count} 題${kind}來考我。${how}`
    ask(page, text)
    setMenu(null)
  }

  const exportNotes = async (rel: string, withChat: boolean, folder = false): Promise<void> => {
    setMenu(null)
    try {
      const to = await window.api.studyExportNotes(page.id, rel, withChat, folder)
      if (to) toast(`Notes saved: ${to.split(/[\\/]/).pop()}`, 'info')
    } catch (err) {
      toast(errText(err))
    }
  }

  // Dragging the line between the two groups.
  const onSplitDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    const box = groupsEl.current?.getBoundingClientRect()
    if (!box) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const frac = (x: number): number => Math.min(0.8, Math.max(0.2, (x - box.left) / box.width))
    const move = (ev: PointerEvent): void => setSplitAt(frac(ev.clientX))
    const end = (ev: PointerEvent): void => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
      setSplitAt(null)
      change((l) => ({ ...l, split: frac(ev.clientX) }))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
  }

  if (error || !ws || !layout)
    return (
      <section className="study-reader" aria-label="Reader">
        <div className={error ? 'reader-error' : 'reader-empty'}>{error ?? 'Opening…'}</div>
      </section>
    )

  const focused = layout.groups[layout.focus]
  const cur = focused?.active ?? ''
  const curPos = pos[layout.focus]?.rel === cur ? pos[layout.focus] : { page: 1, pages: 1 }
  const curPdf = studyKind(cur) === 'pdf'
  const split = layout.groups.length > 1
  const share = splitAt ?? layout.split ?? 0.5
  const rootName = ws.root.split(/[\\/]/).filter(Boolean).pop() ?? ws.root
  // Tabs show the file name, and its folder when two open files share a name.
  const labelOf = (rel: string): string => {
    const name = baseName(rel)
    const twins = openFiles(layout).filter((t) => t !== rel && baseName(t) === name)
    if (!twins.length) return name
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : rootName
    return `${name} · ${dir.split('/').pop()}`
  }

  const onDragOver = (e: React.DragEvent, g: number): void => {
    const types = e.dataTransfer.types
    if (!types.includes(TAB_DRAG) && !types.includes(TREE_DRAG)) return
    e.preventDefault()
    // Over the right third of a single group: a new group on the right.
    const r = e.currentTarget.getBoundingClientRect()
    setDrop(!split && e.clientX > r.left + r.width * 0.66 ? 1 : g)
  }
  const onDrop = (e: React.DragEvent): void => {
    const to = drop
    setDrop(null)
    if (to === null) return
    e.preventDefault()
    const tab = e.dataTransfer.getData(TAB_DRAG)
    if (tab) {
      const { g, rel } = JSON.parse(tab) as { g: number; rel: string }
      change((l) => moveFile(l, g, rel, to))
      return
    }
    const rel = e.dataTransfer.getData(TREE_DRAG)
    if (rel) change((l) => moveFile(l, null, rel, to))
  }

  return (
    <section className="study-reader" aria-label="Reader" data-split={split ? '1' : '0'}>
      <button
        className="pip-label label"
        onClick={() => useStore.getState().setStudyPip(!useStore.getState().studyPip)}
        title={`Show or hide ${who}`}
      >
        <span>{who}</span>
        <span className="pip-toggle" aria-hidden="true" />
      </button>
      <header className="reader-bar">
        <div className="modes icon-modes reader-side" role="group" aria-label="Sidebar">
          {SIDES.map((s) => (
            <button
              key={s.id}
              aria-pressed={layout.side === s.id}
              onClick={() => change((l) => ({ ...l, side: l.side === s.id ? null : s.id }))}
              title={s.title}
              aria-label={s.title}
            >
              <Icon name={s.icon} />
            </button>
          ))}
        </div>
        <span className="reader-spacer" />
        <button
          className="icon-btn"
          aria-pressed={split}
          disabled={!split && !cur}
          onClick={() => change(toggleSplit)}
          title={split ? 'Back to one side (Ctrl+\\)' : 'Open this file on the right too (Ctrl+\\)'}
          aria-label="Split view"
        >
          <Icon name="split" />
        </button>
        <StudyViewSwitch />
        <div className="reader-pop-anchor">
          <button
            className="icon-btn"
            aria-pressed={menu === 'quiz'}
            disabled={!cur && !!ws.single}
            onClick={() => setMenu((m) => (m === 'quiz' ? null : 'quiz'))}
            title="Quiz me on this file or the folder"
            aria-label="Quiz"
          >
            <Icon name="quiz" />
          </button>
          {menu === 'quiz' && (
            <QuizPopover
              key={cur}
              folder={!ws.single}
              file={cur}
              tabs={openFiles(layout)}
              pdf={curPdf}
              cur={curPos.page}
              pages={curPos.pages}
              onSend={(scope, count, kind) => sendQuiz(scope, count, kind, cur, curPdf)}
            />
          )}
        </div>
        <div className="reader-pop-anchor">
          <button
            className="icon-btn"
            aria-pressed={menu === 'export'}
            disabled={!cur && !!ws.single}
            onClick={() => setMenu((m) => (m === 'export' ? null : 'export'))}
            title="Export notes (bookmarks, highlights, notes)"
            aria-label="Export notes"
          >
            <Icon name="export" />
          </button>
          {menu === 'export' && (
            <div className="reader-pop" role="menu">
              {cur && (
                <>
                  <button className="reader-pop-item" onClick={() => void exportNotes(cur, false)}>
                    Notes of {baseName(cur)} (bookmarks, highlights, notes)
                  </button>
                  <button className="reader-pop-item" onClick={() => void exportNotes(cur, true)}>
                    Notes of {baseName(cur)} + chat digest
                  </button>
                </>
              )}
              {!ws.single && (
                <>
                  <button
                    className="reader-pop-item"
                    onClick={() => void exportNotes(cur, false, true)}
                  >
                    Notes of the whole folder (a section per file)
                  </button>
                  <button
                    className="reader-pop-item"
                    onClick={() => void exportNotes(cur, true, true)}
                  >
                    Whole folder + chat digest
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </header>

      <div className="reader-main">
        {layout.side && (
          <aside className="reader-sidebar">
            {layout.side === 'files' ? (
              <Explorer
                page={page.id}
                title={rootName}
                open={layout.open}
                active={cur}
                changed={tree}
                office={ws.office}
                indexing={indexing}
                onToggle={(dir) =>
                  change((l) => ({
                    ...l,
                    open: l.open.includes(dir) ? l.open.filter((d) => d !== dir) : [...l.open, dir]
                  }))
                }
                onOpen={(rel, pin) => change((l) => openFile(l, rel, pin))}
              />
            ) : layout.side === 'search' ? (
              <SearchPanel
                page={page.id}
                focusRev={searchFocus}
                rev={tree.rev}
                onPick={(hit, query) => {
                  change((l) => openFile(l, hit.rel, true))
                  setJump((j) => ({ ...hit, query, n: (j?.n ?? 0) + 1 }))
                }}
              />
            ) : (
              <div className="reader-side-slot" ref={setSideEl} />
            )}
          </aside>
        )}
        <div
          className="reader-groups"
          ref={groupsEl}
          style={{
            gridTemplateColumns: split ? `${share}fr 1px ${1 - share}fr` : 'minmax(0, 1fr)'
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
          }}
        >
          {layout.groups.map((g, i) => (
            <Group
              key={i}
              index={i}
              page={page}
              group={g}
              focused={i === layout.focus}
              split={split}
              rev={rev}
              missing={missing}
              side={i === layout.focus ? layout.side : null}
              sideEl={i === layout.focus ? sideEl : null}
              drop={drop === i}
              jump={i === layout.focus ? jump : null}
              labelOf={labelOf}
              onFocus={() => i !== layout.focus && change((l) => ({ ...l, focus: i }))}
              onActivate={(rel) => change((l) => openFile(l, rel, false, i))}
              onPin={(rel) => change((l) => pinFile(l, i, rel))}
              onClose={(rel) => change((l) => closeFile(l, i, rel))}
              onSide={(side) => change((l) => ({ ...l, side }))}
              onPos={(rel, p, n) =>
                setPos((x) =>
                  x[i]?.rel === rel && x[i].page === p && x[i].pages === n
                    ? x
                    : { ...x, [i]: { rel, page: p, pages: n } }
                )
              }
              onStamp={(rel, stamp) => {
                stamps.current[rel] = stamp
                setMissing((m) =>
                  !!m[rel] === (stamp === null) ? m : { ...m, [rel]: stamp === null }
                )
              }}
              onDragOver={(e) => onDragOver(e, i)}
              onDrop={onDrop}
              divider={split && i === 0 ? onSplitDrag : undefined}
            />
          ))}
          {drop === 1 && !split && <div className="reader-drop-right" />}
        </div>
      </div>
      {quick && (
        <QuickOpen
          page={page.id}
          office={ws.office}
          onClose={() => setQuick(false)}
          onOpen={(rel) => {
            setQuick(false)
            change((l) => openFile(l, rel, true))
          }}
        />
      )}
    </section>
  )
}

/** One editor group: its file tabs and the focused tab's file. */
function Group({
  index,
  page,
  group,
  focused,
  split,
  rev,
  missing,
  side,
  sideEl,
  drop,
  jump,
  labelOf,
  onFocus,
  onActivate,
  onPin,
  onClose,
  onSide,
  onPos,
  onStamp,
  onDragOver,
  onDrop,
  divider
}: {
  index: number
  page: TabInfo
  group: StudyLayout['groups'][number]
  focused: boolean
  split: boolean
  rev: Record<string, number>
  missing: Record<string, boolean>
  side: StudySide | null
  sideEl: HTMLElement | null
  drop: boolean
  jump: Jump | null
  labelOf: (rel: string) => string
  onFocus: () => void
  onActivate: (rel: string) => void
  onPin: (rel: string) => void
  onClose: (rel: string) => void
  onSide: (side: StudySide) => void
  onPos: (rel: string, page: number, pages: number) => void
  onStamp: (rel: string, stamp: string | null) => void
  onDragOver: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
  divider?: (e: React.PointerEvent<HTMLDivElement>) => void
}): React.JSX.Element {
  const active = group.active
  return (
    <>
      <div
        className="reader-group"
        data-focus={focused && split ? '1' : '0'}
        data-drop={drop ? '1' : '0'}
        onPointerDownCapture={onFocus}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <div className="file-tabs" role="tablist">
          {group.tabs.map((rel) => (
            <div
              key={rel}
              role="tab"
              className="file-tab"
              aria-selected={rel === active}
              data-preview={group.preview === rel ? '1' : '0'}
              data-missing={missing[rel] ? '1' : '0'}
              title={`${rel}${group.preview === rel ? '\nPreview — double-click to keep it open' : ''}`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(TAB_DRAG, JSON.stringify({ g: index, rel }))
                e.dataTransfer.effectAllowed = 'move'
              }}
              onClick={() => onActivate(rel)}
              onDoubleClick={() => onPin(rel)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  onClose(rel)
                }
              }}
            >
              <span className="file-tab-name">{labelOf(rel)}</span>
              {missing[rel] ? (
                <span className="file-tab-flag" data-tone="alert" title="Moved or deleted on disk">
                  DELETED
                </span>
              ) : rev[rel] ? (
                <span key={rev[rel]} className="file-tab-flag file-tab-updated">
                  UPDATED
                </span>
              ) : null}
              <button
                className="file-tab-x"
                aria-label={`Close ${rel}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onClose(rel)
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        {active ? (
          <DocView
            key={active}
            page={page}
            rel={active}
            rev={rev[active] ?? 0}
            jump={jump?.rel === active ? jump : null}
            side={side}
            sideEl={sideEl}
            onPos={(p, n) => onPos(active, p, n)}
            onStamp={(stamp) => onStamp(active, stamp)}
            onPin={() => onPin(active)}
            onSide={onSide}
          />
        ) : (
          <div className="reader-group-empty">
            <span className="label">No file open</span>
            <span>
              Pick a file in Files (Ctrl+B) or by name (Ctrl+K). Click to preview it, double-click
              to keep it.
            </span>
            <span>Drag a tab or a file to the right edge to read two side by side (Ctrl+\).</span>
          </div>
        )}
      </div>
      {divider && <div className="reader-divider" onPointerDown={divider} title="Drag to resize" />}
    </>
  )
}

/** What a quiz covers: the focused file (PDF: a page range), some open files, or the whole folder */
type QuizScope =
  | { kind: 'file'; from: number; to: number }
  | { kind: 'files'; files: string[] }
  | { kind: 'folder' }

function QuizPopover({
  folder,
  file,
  tabs,
  pdf,
  cur,
  pages,
  onSend
}: {
  /** A folder session (more than one file to choose from) */
  folder: boolean
  /** The focused file ('' = none) */
  file: string
  /** Files open in tabs */
  tabs: string[]
  pdf: boolean
  cur: number
  pages: number
  onSend: (scope: QuizScope, count: number, kind: string) => void
}): React.JSX.Element {
  const [scope, setScope] = useState<QuizScope['kind']>(file ? 'file' : 'folder')
  const [picked, setPicked] = useState<string[]>(tabs)
  const [from, setFrom] = useState(cur)
  const [to, setTo] = useState(Math.min(pages, cur + 4))
  const [count, setCount] = useState(5)
  const [kind, setKind] = useState('題（選擇題和問答題混合）')
  const ready = scope !== 'files' || picked.length > 0
  return (
    <div className="reader-pop quiz-pop">
      <div className="label">Quiz me</div>
      {folder && (
        <div className="modes quiz-kinds" role="group" aria-label="Quiz on">
          <button aria-pressed={scope === 'file'} disabled={!file} onClick={() => setScope('file')}>
            This file
          </button>
          <button
            aria-pressed={scope === 'files'}
            disabled={tabs.length < 2}
            onClick={() => setScope('files')}
          >
            Open files
          </button>
          <button aria-pressed={scope === 'folder'} onClick={() => setScope('folder')}>
            Whole folder
          </button>
        </div>
      )}
      {scope === 'files' && (
        <div className="quiz-files">
          {tabs.map((t) => (
            <label key={t} className="quiz-file" title={t}>
              <input
                type="checkbox"
                checked={picked.includes(t)}
                onChange={(e) =>
                  setPicked((p) => (e.target.checked ? [...p, t] : p.filter((x) => x !== t)))
                }
              />
              <span>{t}</span>
            </label>
          ))}
        </div>
      )}
      {scope === 'file' && pdf && (
        <label className="quiz-row">
          <span>Pages</span>
          <input
            type="number"
            min={1}
            max={pages}
            value={from}
            onChange={(e) => setFrom(+e.target.value)}
          />
          <span>–</span>
          <input
            type="number"
            min={1}
            max={pages}
            value={to}
            onChange={(e) => setTo(+e.target.value)}
          />
        </label>
      )}
      <label className="quiz-row">
        <span>Questions</span>
        <input
          type="number"
          min={1}
          max={20}
          value={count}
          onChange={(e) => setCount(+e.target.value)}
        />
      </label>
      <div className="modes quiz-kinds">
        {[
          ['題（選擇題和問答題混合）', 'Mixed'],
          ['題選擇題', 'Multiple choice'],
          ['題問答題', 'Short answer'],
          ['題計算或推導題', 'Problems']
        ].map(([v, l]) => (
          <button key={v} aria-pressed={kind === v} onClick={() => setKind(v)}>
            {l}
          </button>
        ))}
      </div>
      <button
        className="btn btn-primary"
        disabled={!ready}
        onClick={() =>
          onSend(
            scope === 'file'
              ? { kind: 'file', from: Math.min(from, to), to: Math.max(from, to) }
              : scope === 'files'
                ? { kind: 'files', files: tabs.filter((t) => picked.includes(t)) }
                : { kind: 'folder' },
            count,
            kind.slice(1)
          )
        }
      >
        Start quiz
      </button>
    </div>
  )
}
