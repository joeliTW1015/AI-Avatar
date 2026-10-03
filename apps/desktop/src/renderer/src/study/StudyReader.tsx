import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  Attachment,
  StudyAnnotations,
  StudyDoc,
  StudyHighlight,
  TabInfo
} from '../../../shared/types'
import { ask } from './ask'
import { StudyViewSwitch } from './StudyViewSwitch'
import { activePage, useStore } from '../store/store'
import { errText } from '../hud/tabs'
import { Markdown } from '../hud/Markdown'
import { MdReader } from './MdReader'
import { PdfReader } from './PdfReader'
import type { OutlineItem, ReaderHandle } from './reader'
import { chunk, flatOffsets, readableText, type ReadChunk } from './text'

const uid = (): string => Math.random().toString(36).slice(2, 10)

/** Drag a floating card by its header (buttons in the header still click). */
function dragBy(e: React.PointerEvent<HTMLElement>, move: (dx: number, dy: number) => void): void {
  if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
  e.preventDefault()
  const el = e.currentTarget
  el.setPointerCapture(e.pointerId)
  let lx = e.clientX
  let ly = e.clientY
  const onMove = (ev: PointerEvent): void => {
    move(ev.clientX - lx, ev.clientY - ly)
    lx = ev.clientX
    ly = ev.clientY
  }
  const end = (): void => {
    el.removeEventListener('pointermove', onMove)
    el.removeEventListener('pointerup', end)
    el.removeEventListener('lostpointercapture', end)
  }
  el.addEventListener('pointermove', onMove)
  el.addEventListener('pointerup', end)
  el.addEventListener('lostpointercapture', end)
}

interface Selection {
  text: string
  page: number
  rects: [number, number, number, number][]
  /** Markdown: where the selection is in the rendered text */
  anchor?: { at: [number, number]; flat: string }
  /** Toolbar position (relative to the reader) */
  x: number
  y: number
}

/** A highlighted passage: Markdown documents keep their formulas as $…$, shown as math. */
function Quoted({ text, math }: { text: string; math: boolean }): React.JSX.Element {
  return math && text.includes('$') ? <Markdown text={text} /> : <>{text}</>
}

/** The study page's reader (PDF or Markdown) — shown in place of the stage on study pages. */
export function StudyReader(): React.JSX.Element | null {
  const page = useStore(activePage)
  const view = useStore((s) => s.studyView)
  if (page?.mode !== 'study' || view === 'chat') return null
  return <Reader key={page.id} page={page} />
}

function Reader({ page }: { page: TabInfo }): React.JSX.Element {
  const [doc, setDoc] = useState<StudyDoc | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ann, setAnn] = useState<StudyAnnotations | null>(null)
  const [handle, setHandle] = useState<ReaderHandle | null>(null)
  const pos = useStore((s) => s.studyPos)
  const [side, setSide] = useState<null | 'outline' | 'marks' | 'notes'>(null)
  const [outline, setOutline] = useState<OutlineItem[] | null>(null)
  const [sel, setSel] = useState<Selection | null>(null)
  const [tr, setTr] = useState<{ text: string; out: string | null; x: number; y: number } | null>(
    null
  )
  const [note, setNote] = useState<{ id: string; x: number; y: number } | null>(null)
  const [reading, setReading] = useState<ReadChunk[] | null>(null)
  const [capture, setCapture] = useState(false)
  const [menu, setMenu] = useState<null | 'quiz' | 'export'>(null)
  const [query, setQuery] = useState('')
  const [pageInput, setPageInput] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const readingRef = useRef<ReadChunk[] | null>(null)
  const toast = (detail: string, tone: 'info' | 'warn' = 'warn'): void =>
    useStore.getState().pushToast({ label: 'STUDY', detail, tone })

  useEffect(() => {
    let live = true
    window.api
      .studyOpen(page.id)
      .then((d) => {
        if (!live) return
        setDoc(d)
        setAnn(d.annotations)
      })
      .catch((err) => live && setError(errText(err)))
    return () => {
      live = false
      useStore.getState().setStudyPos(null)
    }
  }, [page.id])

  // Annotations are saved shortly after each change.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef<{ path: string; ann: StudyAnnotations } | null>(null)
  const flush = useCallback((): void => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = null
    if (pending.current)
      void window.api.studySaveAnnotations(pending.current.path, pending.current.ann)
    pending.current = null
  }, [])
  // Leaving the page (another tab) saves the reading position at once, before it is reopened.
  useEffect(() => flush, [flush])
  const update = useCallback(
    (fn: (a: StudyAnnotations) => StudyAnnotations): void => {
      setAnn((a) => {
        if (!a || !doc) return a
        const next = fn(a)
        if (saveTimer.current) clearTimeout(saveTimer.current)
        pending.current = { path: doc.path, ann: next }
        saveTimer.current = setTimeout(flush, 400)
        return next
      })
    },
    [doc, flush]
  )

  const onView = useCallback(
    (p: number, left: number, top: number) =>
      update((a) => ({ ...a, lastPage: p, lastLeft: left, lastTop: top })),
    [update]
  )
  const onScroll = useCallback(
    (f: number) => update((a) => (a.lastScroll === f ? a : { ...a, lastScroll: f })),
    [update]
  )

  const onPos = useCallback((p: number, n: number) => {
    useStore.getState().setStudyPos({ page: p, pages: n })
    setPageInput(String(p))
  }, [])

  // Reading aloud: main says which chunk is playing.
  useEffect(
    () =>
      window.api.onAvatarEvent((ev) => {
        if (ev.t !== 'reading' || ev.page !== page.id) return
        const chunks = readingRef.current
        handle?.showReading(ev.index >= 0 && chunks ? (chunks[ev.index] ?? null) : null)
      }),
    [handle, page.id]
  )

  const read = async (chunks: ReadChunk[], full: boolean): Promise<void> => {
    if (!chunks.length) return toast('Nothing to read here')
    readingRef.current = chunks
    setReading(chunks)
    try {
      const from = chunks[0].page || 1
      const to = chunks.at(-1)!.page || 1
      await window.api.studyRead(
        page.id,
        chunks.map((c) => c.text),
        full ? { from, to } : undefined
      )
    } catch (err) {
      toast(errText(err))
    } finally {
      readingRef.current = null
      setReading(null)
      handle?.showReading(null)
    }
  }
  const stopReading = (): void => void window.api.studyStopReading()

  // The selection toolbar follows a text selection inside the document.
  const onMouseUp = (): void => {
    if (capture) return
    // Let the selection settle (a click inside a selection clears it after mouseup).
    requestAnimationFrame(() => {
      const s = window.getSelection()
      if (!s || s.isCollapsed || !s.rangeCount || !root.current) return setSel(null)
      const range = s.getRangeAt(0)
      const body = root.current.querySelector('.pdf-box, .md-box')
      if (!body?.contains(range.commonAncestorContainer)) return setSel(null)
      // Markdown: formulas as LaTeX (the selection's own text drops or garbles them).
      const mdRoot = body.querySelector('.md-page')
      const text = (mdRoot ? readableText(range) : s.toString()).trim()
      if (!text) return setSel(null)
      // The page is whichever one the selected text sits on (the selection may start in a margin
      // or between pages); a selection across pages is highlighted on its first page.
      const rects: Selection['rects'] = []
      let n = 0
      const pages = [...body.querySelectorAll<HTMLElement>('.page')]
      const inner = (
        el: HTMLElement
      ): { left: number; top: number; width: number; height: number } => {
        // The highlight layer is positioned in the page's padding box (pdf.js pages have a border).
        const bb = el.getBoundingClientRect()
        return {
          left: bb.left + el.clientLeft,
          top: bb.top + el.clientTop,
          width: el.clientWidth,
          height: el.clientHeight
        }
      }
      let pr: ReturnType<typeof inner> | null = null
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue
        if (!pr) {
          const el = pages.find((p) => {
            const b = p.getBoundingClientRect()
            return r.top + r.height / 2 >= b.top && r.top + r.height / 2 <= b.bottom
          })
          if (!el) continue
          n = Number(el.dataset.pageNumber ?? 0)
          pr = inner(el)
        }
        const cy = r.top + r.height / 2
        if (cy < pr.top || cy > pr.top + pr.height) continue
        rects.push([
          (r.left - pr.left) / pr.width,
          (r.top - pr.top) / pr.height,
          r.width / pr.width,
          r.height / pr.height
        ])
      }
      // Markdown: anchor by position now (clicking a toolbar button may clear the selection).
      const anchor = mdRoot ? (flatOffsets(mdRoot, range) ?? undefined) : undefined
      const box = range.getBoundingClientRect()
      const rb = root.current.getBoundingClientRect()
      setSel({
        text,
        page: n,
        rects,
        anchor,
        x: Math.min(Math.max(box.left + box.width / 2 - rb.left, 150), rb.width - 150),
        y: Math.max(box.top - rb.top - 46, 52)
      })
    })
  }

  const highlightSel = (withNote: boolean): void => {
    if (!sel) return
    const h: StudyHighlight = {
      id: uid(),
      page: sel.page,
      rects: sel.rects,
      text: sel.text,
      ...(sel.anchor ?? {}),
      createdAt: Date.now()
    }
    update((a) => ({ ...a, highlights: [...a.highlights, h] }))
    if (withNote) setNote({ id: h.id, x: sel.x, y: sel.y + 50 })
    window.getSelection()?.removeAllRanges()
    setSel(null)
  }

  const translateSel = (): void => {
    if (!sel) return
    const item = { text: sel.text, out: null, x: sel.x, y: sel.y + 50 }
    setTr(item)
    setSel(null)
    window.api
      .studyTranslate(item.text)
      .then((out) => setTr((t) => (t && t.text === item.text ? { ...t, out } : t)))
      .catch((err) => setTr((t) => (t ? { ...t, out: `Translation failed: ${errText(err)}` } : t)))
  }

  const explainSel = (): void => {
    if (!sel) return
    const where = sel.page ? `（第 ${sel.page} 頁）` : ''
    ask(page, `請解釋這段${where}：\n\n> ${sel.text.replace(/\n+/g, '\n> ')}`)
    setSel(null)
  }

  const readSel = (): void => {
    if (!sel) return
    void read(chunk(sel.text, sel.page), false)
    setSel(null)
  }

  const addBookmark = (): void => {
    if (!handle || !doc) return
    const p = handle.page()
    const at = doc.kind === 'md' ? handle.scrollFraction() : undefined
    const label = doc.kind === 'pdf' ? `Page ${p}` : `${Math.round((at ?? 0) * 100)}%`
    update((a) => ({
      ...a,
      bookmarks: [...a.bookmarks, { id: uid(), page: p, at, label, createdAt: Date.now() }]
    }))
    setSide('marks')
  }

  // Drag a box over the page; the screenshot goes to the chat as an image.
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const finishCapture = async (d: NonNullable<typeof drag>): Promise<void> => {
    const rb = root.current!.getBoundingClientRect()
    const x = Math.min(d.x0, d.x1)
    const y = Math.min(d.y0, d.y1)
    const width = Math.abs(d.x1 - d.x0)
    const height = Math.abs(d.y1 - d.y0)
    setDrag(null)
    setCapture(false)
    if (width < 12 || height < 12) return
    // Wait for the selection box to disappear before taking the picture.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    try {
      const data = await window.api.studyCapture({ x: rb.left + x, y: rb.top + y, width, height })
      const p = handle?.page() ?? 0
      const att: Attachment = {
        kind: 'image',
        name: `capture${doc?.kind === 'pdf' ? `-p${p}` : ''}.png`,
        size: Math.round((data.length * 3) / 4),
        mediaType: 'image/png',
        data
      }
      ask(page, `請解釋這張截圖的內容${doc?.kind === 'pdf' ? `（第 ${p} 頁）` : ''}。`, [att])
    } catch (err) {
      toast(errText(err))
    }
  }

  const sendQuiz = (from: number, to: number, count: number, kind: string): void => {
    const range = doc?.kind === 'pdf' ? `第 ${from}–${to} 頁` : '這份文件'
    ask(
      page,
      `請根據${range}的內容出 ${count} 題${kind}來考我。一次只出一題，等我作答後再批改、詳細講解，然後出下一題。全部結束後，把題目、我的答案、正確答案和評語整理存成 quiz.md。`
    )
    setMenu(null)
  }

  const exportNotes = async (withChat: boolean): Promise<void> => {
    setMenu(null)
    try {
      const to = await window.api.studyExportNotes(page.id, withChat)
      if (to) toast(`Notes saved: ${to.split(/[\\/]/).pop()}`, 'info')
    } catch (err) {
      toast(errText(err))
    }
  }

  useEffect(() => {
    if (side === 'outline' && handle && outline === null) void handle.outline().then(setOutline)
  }, [side, handle, outline])

  // Escape: close popups first, then stop reading / capturing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (capture || sel || tr || note || menu) {
        e.stopPropagation()
        setCapture(false)
        setDrag(null)
        setSel(null)
        setTr(null)
        setNote(null)
        setMenu(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capture, sel, tr, note, menu])

  const editing = note && ann?.highlights.find((h) => h.id === note.id)
  const pages = pos?.pages ?? 1
  const cur = pos?.page ?? 1

  return (
    <section className="study-reader" ref={root} aria-label="Reader">
      <button
        className="pip-label label"
        onClick={() => useStore.getState().setStudyPip(!useStore.getState().studyPip)}
        title="Show or hide Chloe"
      >
        <span>{reading ? 'Chloe · reading' : 'Chloe'}</span>
        <span className="pip-toggle" aria-hidden="true" />
      </button>
      <header className="reader-bar">
        <div className="modes reader-side" role="group" aria-label="Sidebar">
          {(['outline', 'marks', 'notes'] as const).map((k) => (
            <button
              key={k}
              aria-pressed={side === k}
              onClick={() => setSide((s) => (s === k ? null : k))}
            >
              {k === 'outline' ? 'Outline' : k === 'marks' ? 'Bookmarks' : 'Notes'}
            </button>
          ))}
        </div>
        {doc?.kind === 'pdf' && (
          <div className="reader-pages">
            <button
              className="tool-btn"
              onClick={() => handle?.goTo(cur - 1)}
              title="Previous page"
            >
              ‹
            </button>
            <span className="label">Page</span>
            <input
              className="reader-page-input"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handle?.goTo(Number(pageInput) || cur)
              }}
            />
            <span className="reader-page-total">/ {String(pages).padStart(3, '0')}</span>
            <button className="tool-btn" onClick={() => handle?.goTo(cur + 1)} title="Next page">
              ›
            </button>
            <button className="tool-btn" onClick={() => handle?.zoom(-1)} title="Zoom out">
              −
            </button>
            <button className="tool-btn" onClick={() => handle?.zoom(1)} title="Zoom in">
              +
            </button>
          </div>
        )}
        <input
          className="reader-find"
          placeholder="Find in document"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && query.trim()) handle?.find(query, true)
          }}
        />
        <span className="reader-spacer" />
        <button className="btn-quiet" onClick={addBookmark} title="Bookmark this place">
          Bookmark
        </button>
        <button
          className="btn-quiet"
          aria-pressed={capture}
          onClick={() => setCapture((c) => !c)}
          title="Drag a box over the page to ask about it (a screenshot goes to the chat)"
        >
          Capture
        </button>
        {reading ? (
          <button className="btn reader-stop" onClick={stopReading}>
            Stop reading
          </button>
        ) : (
          <button
            className="btn"
            disabled={!handle}
            onClick={async () => handle && void read(await handle.readFrom(), true)}
            title="Chloe reads the document aloud from this page"
          >
            Read aloud
          </button>
        )}
        <StudyViewSwitch />
        <div className="reader-pop-anchor">
          <button
            className="btn-quiet"
            onClick={() => setMenu((m) => (m === 'quiz' ? null : 'quiz'))}
          >
            Quiz
          </button>
          {menu === 'quiz' && (
            <QuizPopover pdf={doc?.kind === 'pdf'} cur={cur} pages={pages} onSend={sendQuiz} />
          )}
        </div>
        <div className="reader-pop-anchor">
          <button
            className="btn-quiet"
            onClick={() => setMenu((m) => (m === 'export' ? null : 'export'))}
          >
            Export
          </button>
          {menu === 'export' && (
            <div className="reader-pop" role="menu">
              <button className="reader-pop-item" onClick={() => void exportNotes(false)}>
                Notes (bookmarks, highlights, notes)
              </button>
              <button className="reader-pop-item" onClick={() => void exportNotes(true)}>
                Notes + chat digest
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="reader-main">
        {side && (
          <aside className="reader-sidebar">
            {side === 'outline' &&
              (outline === null ? (
                <div className="reader-empty">Loading…</div>
              ) : outline.length ? (
                outline.map((o, i) => (
                  <button
                    key={i}
                    className="reader-side-item"
                    style={{ paddingLeft: 12 + o.depth * 12 }}
                    onClick={o.go}
                  >
                    {o.title}
                  </button>
                ))
              ) : (
                <div className="reader-empty">This document has no outline.</div>
              ))}
            {side === 'marks' &&
              (ann?.bookmarks.length ? (
                ann.bookmarks.map((b) => (
                  <div key={b.id} className="reader-side-row">
                    <button
                      className="reader-side-item"
                      onClick={() =>
                        doc?.kind === 'pdf' ? handle?.goTo(b.page) : handle?.scrollTo(b.at ?? 0)
                      }
                    >
                      <input
                        className="reader-mark-label"
                        value={b.label}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          update((a) => ({
                            ...a,
                            bookmarks: a.bookmarks.map((x) =>
                              x.id === b.id ? { ...x, label: e.target.value } : x
                            )
                          }))
                        }
                      />
                    </button>
                    <button
                      className="reader-side-x"
                      title="Remove bookmark"
                      onClick={() =>
                        update((a) => ({
                          ...a,
                          bookmarks: a.bookmarks.filter((x) => x.id !== b.id)
                        }))
                      }
                    >
                      ×
                    </button>
                  </div>
                ))
              ) : (
                <div className="reader-empty">No bookmarks. Use Bookmark in the toolbar.</div>
              ))}
            {side === 'notes' &&
              (ann?.highlights.length ? (
                [...ann.highlights]
                  .sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)
                  .map((h) => (
                    <button
                      key={h.id}
                      className="reader-side-item reader-note-item"
                      onClick={() => {
                        handle?.showHighlight(h)
                        // The highlight lands a third of the way down: open its note below it,
                        // not over it.
                        const rb = root.current!.getBoundingClientRect()
                        const doc = root.current!.querySelector('.reader-doc')!
                        const db = doc.getBoundingClientRect()
                        setNote({
                          id: h.id,
                          x: 260,
                          y: Math.min(db.top - rb.top + db.height * 0.62, rb.height - 240)
                        })
                      }}
                    >
                      {h.page > 0 && <span className="label">p.{h.page}</span>}
                      <span className="reader-note-quote">
                        <Quoted text={h.text} math={doc?.kind === 'md'} />
                      </span>
                      {h.note && <span className="reader-note-text">{h.note}</span>}
                    </button>
                  ))
              ) : (
                <div className="reader-empty">Select text, then Highlight or Note.</div>
              ))}
          </aside>
        )}
        <div className="reader-doc" onMouseUp={onMouseUp}>
          {error && <div className="reader-error">{error}</div>}
          {!doc && !error && <div className="reader-empty">Opening…</div>}
          {doc?.kind === 'pdf' && ann && (
            <PdfReader
              data={doc.data as ArrayBuffer}
              startPage={doc.annotations.lastPage}
              startAt={
                doc.annotations.lastTop !== undefined
                  ? { left: doc.annotations.lastLeft ?? 0, top: doc.annotations.lastTop }
                  : undefined
              }
              highlights={ann.highlights}
              onReady={setHandle}
              onPos={onPos}
              onView={onView}
              onText={
                doc.indexed
                  ? undefined
                  : (texts) => void window.api.studyIndex(page.id, texts).catch(() => {})
              }
              onHighlightClick={(id, at) => {
                const rb = root.current!.getBoundingClientRect()
                setNote({ id, x: at.x - rb.left, y: at.y - rb.top + 16 })
              }}
            />
          )}
          {doc?.kind === 'md' && ann && (
            <MdReader
              text={doc.data as string}
              session={page.appSessionId}
              startScroll={doc.annotations.lastScroll}
              onScroll={onScroll}
              highlights={ann.highlights}
              onReady={setHandle}
              onPos={onPos}
              onHighlightClick={(id, at) => {
                const rb = root.current!.getBoundingClientRect()
                setNote({ id, x: at.x - rb.left, y: at.y - rb.top + 16 })
              }}
            />
          )}
          {capture && (
            <div
              className="capture-layer"
              onMouseDown={(e) => {
                const rb = root.current!.getBoundingClientRect()
                const x = e.clientX - rb.left
                const y = e.clientY - rb.top
                setDrag({ x0: x, y0: y, x1: x, y1: y })
              }}
              onMouseMove={(e) => {
                if (!drag) return
                const rb = root.current!.getBoundingClientRect()
                setDrag({ ...drag, x1: e.clientX - rb.left, y1: e.clientY - rb.top })
              }}
              onMouseUp={() => drag && void finishCapture(drag)}
            >
              <span className="capture-hint label">Drag a box to ask about it · Esc to cancel</span>
            </div>
          )}
        </div>
      </div>

      {drag && (
        <div
          className="capture-box"
          style={{
            left: Math.min(drag.x0, drag.x1),
            top: Math.min(drag.y0, drag.y1),
            width: Math.abs(drag.x1 - drag.x0),
            height: Math.abs(drag.y1 - drag.y0)
          }}
        >
          <span className="capture-readout">
            {Math.round(Math.abs(drag.x1 - drag.x0))} × {Math.round(Math.abs(drag.y1 - drag.y0))}
          </span>
        </div>
      )}

      {sel && (
        <div className="sel-bar" style={{ left: sel.x, top: sel.y }} role="toolbar">
          <button onClick={translateSel} title="Translate into Traditional Chinese (Haiku)">
            Translate
          </button>
          <button onClick={explainSel} title="Ask the tutor to explain this">
            Explain
          </button>
          <button onClick={readSel} title="Chloe reads this aloud">
            Read aloud
          </button>
          <span className="sel-sep" />
          <button onClick={() => highlightSel(false)} title="Highlight">
            Highlight
          </button>
          <button onClick={() => highlightSel(true)} title="Highlight with a note">
            Note
          </button>
        </div>
      )}

      {tr && (
        <div className="float-card tr-card" style={{ left: tr.x, top: tr.y }}>
          <header
            className="float-head"
            title="Drag to move"
            onPointerDown={(e) =>
              dragBy(e, (dx, dy) =>
                setTr((t) => t && { ...t, x: t.x + dx, y: Math.max(0, t.y + dy) })
              )
            }
          >
            <span className="label">Translation · Haiku</span>
            <button className="float-x" onClick={() => setTr(null)} aria-label="Close">
              ×
            </button>
          </header>
          <div className="tr-out">{tr.out ?? <span className="tr-wait">Translating…</span>}</div>
        </div>
      )}

      {editing && note && (
        <div className="float-card note-card" style={{ left: note.x, top: note.y }}>
          <header
            className="float-head"
            title="Drag to move"
            onPointerDown={(e) =>
              dragBy(e, (dx, dy) =>
                setNote((n) => n && { ...n, x: n.x + dx, y: Math.max(0, n.y + dy) })
              )
            }
          >
            <span className="label">Note{editing.page ? ` · p.${editing.page}` : ''}</span>
            <button className="float-x" onClick={() => setNote(null)} aria-label="Close">
              ×
            </button>
          </header>
          <blockquote className="note-quote">
            <Quoted text={editing.text} math={doc?.kind === 'md'} />
          </blockquote>
          <textarea
            className="note-text"
            autoFocus
            placeholder="Your note"
            value={editing.note ?? ''}
            onChange={(e) =>
              update((a) => ({
                ...a,
                highlights: a.highlights.map((h) =>
                  h.id === editing.id ? { ...h, note: e.target.value } : h
                )
              }))
            }
          />
          <footer className="note-foot">
            <button
              className="btn-quiet"
              data-danger="1"
              onClick={() => {
                update((a) => ({
                  ...a,
                  highlights: a.highlights.filter((h) => h.id !== editing.id)
                }))
                setNote(null)
              }}
            >
              Remove highlight
            </button>
            <button className="btn" onClick={() => setNote(null)}>
              Done
            </button>
          </footer>
        </div>
      )}
    </section>
  )
}

function QuizPopover({
  pdf,
  cur,
  pages,
  onSend
}: {
  pdf: boolean
  cur: number
  pages: number
  onSend: (from: number, to: number, count: number, kind: string) => void
}): React.JSX.Element {
  const [from, setFrom] = useState(cur)
  const [to, setTo] = useState(Math.min(pages, cur + 4))
  const [count, setCount] = useState(5)
  const [kind, setKind] = useState('題（選擇題和問答題混合）')
  return (
    <div className="reader-pop quiz-pop">
      <div className="label">Quiz me</div>
      {pdf && (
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
        onClick={() => onSend(Math.min(from, to), Math.max(from, to), count, kind.slice(1))}
      >
        Start quiz
      </button>
    </div>
  )
}
