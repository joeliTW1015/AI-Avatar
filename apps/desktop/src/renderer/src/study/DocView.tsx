import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  Attachment,
  StudyAnnotations,
  StudyDoc,
  StudyHighlight,
  StudySide,
  StudyTranslation,
  TabInfo
} from '../../../shared/types'
import { ask } from './ask'
import { useStore } from '../store/store'
import { errText } from '../hud/tabs'
import { Markdown } from '../hud/Markdown'
import { CodeReader } from './CodeReader'
import { Icon } from './icons'
import { ImageReader } from './ImageReader'
import { MdReader } from './MdReader'
import { PdfReader } from './PdfReader'
import type { OutlineItem, ReaderHandle } from './reader'
import type { Jump } from './StudyReader'
import { studyKind } from '../../../shared/studyFiles'
import { chunk, flatOffsets, readableText, spoken, type ReadChunk } from './text'

const uid = (): string => Math.random().toString(36).slice(2, 10)

/** Annotation changes of a file, by its path, between views showing the same file */
const annBus = new EventTarget()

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
  /** Markdown / code: where the selection is in the rendered text */
  anchor?: { at: [number, number]; flat: string }
  /** Toolbar position (relative to the view) */
  x: number
  y: number
}

/** A highlighted passage: Markdown documents keep their formulas as $…$, shown as math. */
function Quoted({ text, math }: { text: string; math: boolean }): React.JSX.Element {
  return math && text.includes('$') ? <Markdown text={text} /> : <>{text}</>
}

/**
 * One open file of the study reader (PDF, Markdown, code / text or a picture) with its toolbar,
 * selection tools (translate, explain, read aloud, highlight, note), capture and reading aloud.
 * Its outline, bookmarks and notes go into the reader's sidebar while its group has the focus.
 */
export function DocView({
  page,
  rel,
  rev,
  jump,
  side,
  sideEl,
  onPos,
  onStamp,
  onPin,
  onSide
}: {
  page: TabInfo
  rel: string
  /** Bumped when the file changed on disk: it is opened again where the reader was */
  rev: number
  /** A place to go to once the file is open (a search hit) */
  jump: Jump | null
  /** The sidebar section to fill (only the focused group gets one) */
  side: StudySide | null
  sideEl: HTMLElement | null
  onPos: (page: number, pages: number) => void
  /** The file as opened (its stamp), or null when it is gone */
  onStamp: (stamp: string | null) => void
  /** The user worked on the file (highlight, bookmark): its preview tab stays */
  onPin: () => void
  onSide: (side: StudySide) => void
}): React.JSX.Element {
  const [doc, setDoc] = useState<StudyDoc | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ann, setAnn] = useState<StudyAnnotations | null>(null)
  const [handle, setHandle] = useState<ReaderHandle | null>(null)
  const [pos, setPos] = useState({ page: 1, pages: 1 })
  const [outline, setOutline] = useState<OutlineItem[] | null>(null)
  const [sel, setSel] = useState<Selection | null>(null)
  const [tr, setTr] = useState<{
    text: string
    out: string | null
    via?: StudyTranslation['via']
    x: number
    y: number
  } | null>(null)
  const [note, setNote] = useState<{ id: string; x: number; y: number } | null>(null)
  const [reading, setReading] = useState<ReadChunk[] | null>(null)
  const [capture, setCapture] = useState(false)
  const [query, setQuery] = useState('')
  const [pageInput, setPageInput] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const readingRef = useRef<ReadChunk[] | null>(null)
  const cb = useRef({ onPos, onStamp, onPin })
  useEffect(() => {
    cb.current = { onPos, onStamp, onPin }
  })
  const toast = (detail: string, tone: 'info' | 'warn' = 'warn'): void =>
    useStore.getState().pushToast({ label: 'STUDY', detail, tone })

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
  // Leaving the file (another tab or page) saves the reading position at once.
  useEffect(() => flush, [flush])

  // Open the file, and again whenever it changed on disk (the reader comes back to the same spot:
  // the position was just saved with the annotations).
  useEffect(() => {
    let live = true
    flush()
    window.api
      .studyOpen(page.id, rel)
      .then((d) => {
        if (!live) return
        setDoc(d)
        setAnn(d.annotations)
        setOutline(null)
        setError(null)
        cb.current.onStamp(d.stamp)
      })
      .catch((err) => {
        if (!live) return
        const msg = errText(err)
        setError(/gone/i.test(msg) ? 'This file was moved or deleted.' : msg)
        cb.current.onStamp(/gone/i.test(msg) ? null : '')
      })
    return () => {
      live = false
    }
  }, [page.id, rel, rev, flush])

  // The same file may be open on both sides: each change goes to the other view too, so neither
  // saves an old copy over the other's highlights.
  const annRef = useRef(ann)
  useEffect(() => {
    annRef.current = ann
  })
  const me = useRef(uid())
  useEffect(() => {
    if (!doc) return
    const on = (e: Event): void => {
      const { from, next } = (e as CustomEvent<{ from: string; next: StudyAnnotations }>).detail
      if (from === me.current) return
      annRef.current = next
      setAnn(next)
      // The other view saves it.
      if (saveTimer.current) clearTimeout(saveTimer.current)
      saveTimer.current = null
      pending.current = null
    }
    annBus.addEventListener(doc.path, on)
    return () => annBus.removeEventListener(doc.path, on)
  }, [doc])

  const update = useCallback(
    (fn: (a: StudyAnnotations) => StudyAnnotations): void => {
      const a = annRef.current
      if (!a || !doc) return
      const next = fn(a)
      if (next === a) return
      annRef.current = next
      setAnn(next)
      if (saveTimer.current) clearTimeout(saveTimer.current)
      pending.current = { path: doc.path, ann: next }
      saveTimer.current = setTimeout(flush, 400)
      annBus.dispatchEvent(new CustomEvent(doc.path, { detail: { from: me.current, next } }))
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
  const onReaderPos = useCallback((p: number, n: number) => {
    setPos({ page: p, pages: n })
    setPageInput(String(p))
    cb.current.onPos(p, n)
  }, [])

  // Reading aloud: main says which chunk is playing (only the view that is reading listens).
  useEffect(
    () =>
      window.api.onAvatarEvent((ev) => {
        if (ev.t !== 'reading' || ev.page !== page.id || !readingRef.current) return
        const chunks = readingRef.current
        handle?.showReading(ev.index >= 0 ? (chunks[ev.index] ?? null) : null)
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
        rel,
        chunks.map((c) => spoken(c.text)),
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
      const body = root.current.querySelector('.pdf-box, .md-box, .code-box')
      if (!body?.contains(range.commonAncestorContainer)) return setSel(null)
      // Markdown: formulas as LaTeX (the selection's own text drops or garbles them).
      const mdRoot = body.querySelector('.md-page')
      const textRoot = mdRoot ?? body.querySelector('.code-text code')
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
      // Markdown / code: anchor by position now (clicking a toolbar button may clear the selection).
      const anchor = textRoot ? (flatOffsets(textRoot, range) ?? undefined) : undefined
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
      ...(sel.page ? { v: 2 as const } : {}),
      text: sel.text,
      ...(sel.anchor ?? {}),
      createdAt: Date.now()
    }
    update((a) => ({ ...a, highlights: [...a.highlights, h] }))
    cb.current.onPin()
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
      .then(({ text: out, via }) =>
        setTr((t) => (t && t.text === item.text ? { ...t, out, via } : t))
      )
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
    const at = doc.kind === 'pdf' ? undefined : handle.scrollFraction()
    const label = doc.kind === 'pdf' ? `Page ${p}` : `${Math.round((at ?? 0) * 100)}%`
    update((a) => ({
      ...a,
      bookmarks: [...a.bookmarks, { id: uid(), page: p, at, label, createdAt: Date.now() }]
    }))
    cb.current.onPin()
    onSide('marks')
  }

  const askImage = async (): Promise<void> => {
    try {
      const att = await window.api.studyAttach(page.id, rel)
      ask(page, '請解釋這張圖片的內容。', [att])
    } catch (err) {
      toast(errText(err))
    }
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

  useEffect(() => {
    if (side === 'outline' && handle && outline === null) void handle.outline().then(setOutline)
  }, [side, handle, outline])

  // Ctrl + wheel (or a trackpad pinch) zooms the file, like the toolbar's − / +; the page's own
  // zoom of the whole window never applies. Small wheel ticks add up to one step.
  useEffect(() => {
    const el = root.current?.querySelector<HTMLElement>('.reader-doc')
    if (!el || !handle) return
    let acc = 0
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      acc += -e.deltaY
      const steps = Math.trunc(acc / 100)
      if (!steps) return
      acc -= steps * 100
      handle.zoom(Math.max(-3, Math.min(3, steps)))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [handle])

  // A search hit: its page (PDF) or line (code), then the words themselves. The reader restores
  // its saved position first, so go a moment later.
  const jumped = useRef(0)
  useEffect(() => {
    if (!jump || !handle || jumped.current === jump.n) return
    jumped.current = jump.n
    const t = setTimeout(() => {
      if (jump.page) handle.goTo(jump.page)
      if (jump.line && doc?.kind === 'code') handle.goTo(jump.line)
      else if (jump.query) handle.find(jump.query)
    }, 450)
    return () => clearTimeout(t)
  }, [jump, handle, doc])

  // Escape: close popups first, then stop capturing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (capture || sel || tr || note) {
        e.stopPropagation()
        setCapture(false)
        setDrag(null)
        setSel(null)
        setTr(null)
        setNote(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capture, sel, tr, note])

  const editing = note && ann?.highlights.find((h) => h.id === note.id)
  const kind = doc?.kind
  const textual = kind === 'pdf' || kind === 'md' || kind === 'code'
  const onHighlightClick = (id: string, at: { x: number; y: number }): void => {
    const rb = root.current!.getBoundingClientRect()
    setNote({ id, x: at.x - rb.left, y: at.y - rb.top + 16 })
  }

  const sidebar =
    side === 'outline' ? (
      outline === null ? (
        <div className="reader-empty">{doc ? 'Loading…' : 'No file open.'}</div>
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
        <div className="reader-empty">This file has no outline.</div>
      )
    ) : side === 'marks' ? (
      ann?.bookmarks.length ? (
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
                update((a) => ({ ...a, bookmarks: a.bookmarks.filter((x) => x.id !== b.id) }))
              }
            >
              ×
            </button>
          </div>
        ))
      ) : (
        <div className="reader-empty">No bookmarks in this file. Use Bookmark in its toolbar.</div>
      )
    ) : side === 'notes' ? (
      ann?.highlights.length ? (
        [...ann.highlights]
          .sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)
          .map((h) => (
            <button
              key={h.id}
              className="reader-side-item reader-note-item"
              onClick={() => {
                handle?.showHighlight(h)
                // The highlight lands a third of the way down: open its note below it, not over it.
                const rb = root.current!.getBoundingClientRect()
                const d = root.current!.querySelector('.reader-doc')!
                const db = d.getBoundingClientRect()
                setNote({
                  id: h.id,
                  x: Math.min(260, rb.width / 2),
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
        <div className="reader-empty">Select text in this file, then Highlight or Note.</div>
      )
    ) : null

  const base = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''

  return (
    <section className="doc-view" ref={root}>
      {sidebar && sideEl && createPortal(sidebar, sideEl)}
      <header className="doc-bar">
        {kind === 'pdf' && (
          <div className="reader-pages">
            <button
              className="tool-btn"
              onClick={() => handle?.goTo(pos.page - 1)}
              title="Previous page"
            >
              ‹
            </button>
            <input
              className="reader-page-input"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handle?.goTo(Number(pageInput) || pos.page)
              }}
            />
            <span className="reader-page-total">/ {String(pos.pages).padStart(3, '0')}</span>
            <button
              className="tool-btn"
              onClick={() => handle?.goTo(pos.page + 1)}
              title="Next page"
            >
              ›
            </button>
          </div>
        )}
        {kind && (
          <div className="reader-pages">
            <button className="tool-btn" onClick={() => handle?.zoom(-1)} title="Zoom out">
              −
            </button>
            {kind === 'image' && (
              <button className="tool-btn" onClick={() => handle?.zoom(0)} title="Fit to the view">
                ▢
              </button>
            )}
            <button className="tool-btn" onClick={() => handle?.zoom(1)} title="Zoom in">
              +
            </button>
          </div>
        )}
        {textual && (
          <input
            className="reader-find"
            placeholder="Find in file"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && query.trim()) handle?.find(query, true)
            }}
          />
        )}
        <span className="reader-spacer" />
        {textual && (
          <button
            className="icon-btn"
            onClick={addBookmark}
            title="Bookmark this place"
            aria-label="Bookmark this place"
          >
            <Icon name="bookmarkAdd" />
          </button>
        )}
        {kind === 'image' && (
          <button
            className="btn-quiet"
            onClick={() => void askImage()}
            title="Send the picture to the tutor and ask about it"
          >
            Ask about it
          </button>
        )}
        {doc && (
          <button
            className="icon-btn"
            aria-pressed={capture}
            onClick={() => setCapture((c) => !c)}
            title="Capture: drag a box over the page to ask about it (a screenshot goes to the chat)"
            aria-label="Capture an area"
          >
            <Icon name="capture" />
          </button>
        )}
        {textual &&
          (reading ? (
            <button
              className="icon-btn reader-stop"
              onClick={stopReading}
              title="Stop reading"
              aria-label="Stop reading"
            >
              <Icon name="stop" />
            </button>
          ) : (
            <button
              className="icon-btn"
              disabled={!handle}
              onClick={async () => handle && void read(await handle.readFrom(), true)}
              title="Read aloud: Chloe reads the file from here"
              aria-label="Read aloud"
            >
              <Icon name="speaker" />
            </button>
          ))}
      </header>

      <div className="reader-doc" onMouseUp={onMouseUp}>
        {error && <div className="reader-error">{error}</div>}
        {!doc && !error && (
          <div className="reader-empty">
            {studyKind(rel) === 'office' ? 'Converting with LibreOffice…' : 'Opening…'}
          </div>
        )}
        {doc?.kind === 'pdf' && ann && (
          <PdfReader
            key={doc.stamp}
            data={doc.data as ArrayBuffer}
            startPage={doc.annotations.lastPage}
            startAt={
              doc.annotations.lastTop !== undefined
                ? { left: doc.annotations.lastLeft ?? 0, top: doc.annotations.lastTop }
                : undefined
            }
            highlights={ann.highlights}
            onReady={setHandle}
            onPos={onReaderPos}
            onView={onView}
            onText={
              doc.indexed
                ? undefined
                : (texts) => void window.api.studyIndex(page.id, rel, texts).catch(() => {})
            }
            onHighlightClick={onHighlightClick}
            onRemeasure={(id, rects) =>
              update((a) => ({
                ...a,
                highlights: a.highlights.map((h) => (h.id === id ? { ...h, rects, v: 2 } : h))
              }))
            }
          />
        )}
        {doc?.kind === 'md' && ann && (
          <MdReader
            key={doc.stamp}
            text={doc.data as string}
            session={page.appSessionId}
            base={base}
            startScroll={doc.annotations.lastScroll}
            onScroll={onScroll}
            highlights={ann.highlights}
            onReady={setHandle}
            onPos={onReaderPos}
            onHighlightClick={onHighlightClick}
          />
        )}
        {doc?.kind === 'code' && ann && (
          <CodeReader
            key={doc.stamp}
            text={doc.data as string}
            lang={doc.lang ?? ''}
            startScroll={doc.annotations.lastScroll}
            onScroll={onScroll}
            highlights={ann.highlights}
            onReady={setHandle}
            onPos={onReaderPos}
            onHighlightClick={onHighlightClick}
          />
        )}
        {doc?.kind === 'image' && doc.url && (
          <ImageReader
            key={doc.stamp}
            url={doc.url}
            name={doc.name}
            onReady={setHandle}
            onPos={onReaderPos}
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
            <span className="label">
              Translation
              {tr.via
                ? ` · ${{ dictionary: 'Dictionary', gemini: 'Gemini', opencode: 'OpenCode', local: 'Local model', haiku: 'Haiku' }[tr.via]}`
                : ''}
            </span>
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
