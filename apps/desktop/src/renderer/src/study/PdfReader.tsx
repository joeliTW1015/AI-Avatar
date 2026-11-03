import { useEffect, useId, useRef, useState } from 'react'
// The legacy builds: pdf.js 6 relies on JS features (Map#getOrInsertComputed) newer than
// Electron's V8, which the legacy builds polyfill.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { TextItem } from 'pdfjs-dist/types/src/display/api'
import {
  EventBus,
  PDFFindController,
  PDFLinkService,
  PDFViewer
} from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import 'pdfjs-dist/legacy/web/pdf_viewer.css'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import type { StudyHighlight } from '../../../shared/types'
import type { OutlineItem, ReaderHandle } from './reader'
import { chunk, findRange, paint, type ReadChunk } from './text'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

type Dest = string | unknown[] | null
interface RawOutline {
  title: string
  dest: Dest
  items: RawOutline[]
}

/**
 * The PDF viewer (Mozilla PDF.js): continuous pages with a text layer, so text can be selected,
 * found, highlighted and read along. Highlights are drawn as boxes over the page (stored as
 * fractions of its size, so they survive zooming).
 */
export function PdfReader({
  data,
  startPage,
  startAt,
  highlights,
  onReady,
  onPos,
  onView,
  onText,
  onHighlightClick,
  onRemeasure
}: {
  data: ArrayBuffer
  startPage?: number
  /** Where in that page the view was (PDF units from the page's top-left) */
  startAt?: { left: number; top: number }
  highlights: StudyHighlight[]
  onReady: (h: ReaderHandle) => void
  onPos: (page: number, pages: number) => void
  /** The view moved: its page and top-left in PDF units */
  onView: (page: number, left: number, top: number) => void
  /** The text of every page, once (for the tutor's index) */
  onText?: (pages: string[]) => void
  onHighlightClick: (id: string, at: { x: number; y: number }) => void
  /** An older highlight measured again from its text (see StudyHighlight.v) */
  onRemeasure?: (id: string, rects: StudyHighlight['rects']) => void
}): React.JSX.Element {
  const owner = useId()
  const box = useRef<HTMLDivElement>(null)
  const viewerEl = useRef<HTMLDivElement>(null)
  const viewer = useRef<PDFViewer | null>(null)
  const pdfDoc = useRef<PDFDocumentProxy | null>(null)
  const hl = useRef(highlights)
  const [error, setError] = useState<string | null>(null)
  const cb = useRef({ onReady, onPos, onView, onText, onHighlightClick, onRemeasure })
  useEffect(() => {
    cb.current = { onReady, onPos, onView, onText, onHighlightClick, onRemeasure }
  })

  /**
   * Highlights saved while the text layer sat off the page (before v 2) are found again by their
   * text on a freshly drawn page and their boxes measured anew.
   */
  const remeasure = (n: number): void => {
    const pageEl = box.current?.querySelector<HTMLElement>(`.page[data-page-number="${n}"]`)
    const layer = pageEl?.querySelector('.textLayer')
    if (!pageEl || !layer) return
    const bb = pageEl.getBoundingClientRect()
    const left = bb.left + pageEl.clientLeft
    const top = bb.top + pageEl.clientTop
    const w = pageEl.clientWidth
    const h = pageEl.clientHeight
    for (const x of hl.current) {
      if (x.page !== n || x.v) continue
      const found = findRange(layer, x.text)
      if (!found) continue
      const rects: StudyHighlight['rects'] = []
      for (const r of found.range.getClientRects())
        if (r.width >= 1 && r.height >= 1)
          rects.push([(r.left - left) / w, (r.top - top) / h, r.width / w, r.height / h])
      if (rects.length) cb.current.onRemeasure?.(x.id, rects)
    }
  }

  /** Boxes for the stored highlights on every rendered page */
  const drawHighlights = (): void => {
    for (const pageEl of box.current?.querySelectorAll<HTMLElement>('.page') ?? []) {
      const n = Number(pageEl.dataset.pageNumber)
      let layer = pageEl.querySelector<HTMLDivElement>(':scope > .hl-layer')
      if (!layer) {
        layer = document.createElement('div')
        layer.className = 'hl-layer'
        pageEl.appendChild(layer)
      }
      const mine = hl.current.filter((x) => x.page === n)
      // Unchanged since the last draw: leave it (this runs on every view update).
      const sig = mine.map((h) => `${h.id}:${h.note ? 1 : 0}`).join()
      if (
        layer.dataset.sig === sig &&
        layer.childElementCount === mine.reduce((c, h) => c + h.rects.length, 0)
      )
        continue
      layer.dataset.sig = sig
      layer.replaceChildren()
      for (const h of mine) {
        for (const [x, y, w, ht] of h.rects) {
          const r = document.createElement('div')
          r.className = 'hl-rect'
          r.dataset.note = h.note ? '1' : '0'
          r.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${ht * 100}%`
          r.title = h.note ? h.note : 'Highlight · click to add a note'
          r.addEventListener('click', (e) =>
            cb.current.onHighlightClick(h.id, { x: e.clientX, y: e.clientY })
          )
          layer.appendChild(r)
        }
      }
    }
  }

  useEffect(() => {
    hl.current = highlights
    drawHighlights()
  }, [highlights])

  useEffect(() => {
    const container = box.current!
    const eventBus = new EventBus()
    const linkService = new PDFLinkService({ eventBus })
    const findController = new PDFFindController({ eventBus, linkService })
    const v = new PDFViewer({
      container,
      viewer: viewerEl.current!,
      eventBus,
      linkService,
      findController,
      removePageBorders: false
    })
    linkService.setViewer(v)
    viewer.current = v
    let cancelled = false
    let reading: { page: number; range: Range } | null = null
    let lastQuery = ''

    eventBus.on('pagesinit', () => {
      v.currentScaleValue = 'page-width'
      if (startPage && startPage > 1) {
        // Back to the exact spot, not just the top of the page.
        if (startAt)
          v.scrollPageIntoView({
            pageNumber: startPage,
            destArray: [null, { name: 'XYZ' }, startAt.left, startAt.top, null]
          })
        else v.currentPageNumber = startPage
      }
      // The view events while the document settles must not overwrite the saved spot.
      setTimeout(() => (tracking = true), 600)
    })
    let tracking = false
    eventBus.on(
      'updateviewarea',
      (e: { location?: { pageNumber: number; left: number; top: number } }) => {
        // pdf.js may have rebuilt a page while scrolling or zooming: make sure its highlights are there.
        drawHighlights()
        if (tracking && e.location)
          cb.current.onView(e.location.pageNumber, e.location.left, e.location.top)
      }
    )
    eventBus.on('pagechanging', (e: { pageNumber: number }) =>
      cb.current.onPos(e.pageNumber, v.pagesCount)
    )
    eventBus.on('pagerendered', drawHighlights)
    eventBus.on('textlayerrendered', (e: { pageNumber: number }) => {
      remeasure(e.pageNumber)
      drawHighlights()
      // The page being read aloud was just (re)drawn: mark its sentence again.
      if (reading && reading.page === e.pageNumber) markReading(reading.page, readingText)
    })

    let readingText = ''
    const markReading = (page: number, text: string): void => {
      const layer = container.querySelector(`.page[data-page-number="${page}"] .textLayer`)
      const found = layer ? findRange(layer, text) : null
      reading = found ? { page, range: found.range } : null
      paint('study-reading', found ? [found.range] : [], owner)
    }

    const pageText = async (n: number): Promise<string> => {
      const page = await pdfDoc.current!.getPage(n)
      const tc = await page.getTextContent()
      return tc.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join('')
    }

    /**
     * A page's text for reading aloud: only print at the main text's size or larger — footnotes,
     * captions, tables and superscript marks are left out, as are sideways text (arXiv stamps)
     * and page numbers.
     */
    const spokenText = async (n: number): Promise<string> => {
      const page = await pdfDoc.current!.getPage(n)
      const [, y0, , y1] = page.view
      const margin = (y1 - y0) * 0.07
      const items = (await page.getTextContent()).items.filter(
        (it): it is TextItem =>
          'str' in it &&
          it.transform[0] > 0 &&
          Math.abs(it.transform[1]) < 0.01 &&
          !(
            /^\s*\d+\s*$/.test(it.str) &&
            (it.transform[5] < y0 + margin || it.transform[5] > y1 - margin)
          )
      )
      const size = (it: (typeof items)[number]): number =>
        Math.round(Math.hypot(it.transform[2], it.transform[3]) * 2) / 2
      const weight = new Map<number, number>()
      for (const it of items) weight.set(size(it), (weight.get(size(it)) ?? 0) + it.str.length)
      const body = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
      // A left-out mark still parts the words around it.
      return items
        .map((it) => (size(it) < body * 0.95 ? ' ' : it.str) + (it.hasEOL ? '\n' : ''))
        .join('')
    }

    const handle: ReaderHandle = {
      page: () => v.currentPageNumber,
      pages: () => v.pagesCount,
      goTo: (n) => {
        v.currentPageNumber = Math.max(1, Math.min(v.pagesCount, n))
      },
      zoom: (steps) => {
        if (steps > 0) v.increaseScale({ steps })
        else v.decreaseScale({ steps: -steps })
      },
      find: (query, again) => {
        const q = query.trim()
        eventBus.dispatch('find', {
          source: null,
          type: again && q === lastQuery ? 'again' : '',
          query: q,
          caseSensitive: false,
          entireWord: false,
          highlightAll: true,
          findPrevious: false,
          matchDiacritics: false
        })
        lastQuery = q
      },
      readFrom: async () => {
        const out: ReadChunk[] = []
        for (let n = v.currentPageNumber; n <= v.pagesCount; n++)
          out.push(...chunk(await spokenText(n), n))
        return out
      },
      showReading: (c) => {
        if (!c) {
          reading = null
          readingText = ''
          paint('study-reading', [], owner)
          return
        }
        readingText = c.text
        if (v.currentPageNumber !== c.page) v.scrollPageIntoView({ pageNumber: c.page })
        markReading(c.page, c.text)
        // Keep the sentence in view as the reading moves down the page.
        const r = reading?.range.getBoundingClientRect()
        const cr = container.getBoundingClientRect()
        if (r && (r.top < cr.top + 40 || r.bottom > cr.bottom - 60))
          container.scrollBy({ top: r.top - cr.top - cr.height / 3, behavior: 'smooth' })
      },
      showHighlight: (h) => {
        const pageEl = container.querySelector<HTMLElement>(`.page[data-page-number="${h.page}"]`)
        if (!pageEl || !h.rects.length) {
          if (h.page) v.currentPageNumber = h.page
          return
        }
        // The page's box is laid out even before it is drawn, so no need to wait for rendering.
        const cr = container.getBoundingClientRect()
        const top = pageEl.getBoundingClientRect().top - cr.top + container.scrollTop
        const y = top + pageEl.clientTop + h.rects[0][1] * pageEl.clientHeight
        container.scrollTo({ top: Math.max(0, y - cr.height / 3), behavior: 'smooth' })
      },
      outline: async () => {
        const raw = ((await pdfDoc.current?.getOutline()) ?? []) as RawOutline[]
        const out: OutlineItem[] = []
        const walk = (items: RawOutline[], depth: number): void => {
          for (const it of items) {
            out.push({
              title: it.title,
              depth,
              go: () => void linkService.goToDestination(it.dest as string)
            })
            if (it.items?.length && depth < 3) walk(it.items, depth + 1)
          }
        }
        walk(raw, 0)
        return out
      },
      scrollFraction: () => 0,
      scrollTo: () => {}
    }

    const task = pdfjs.getDocument({
      data: new Uint8Array(data.slice(0)),
      cMapUrl: 'pdfjs://cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'pdfjs://standard_fonts/',
      wasmUrl: 'pdfjs://wasm/',
      iccUrl: 'pdfjs://iccs/'
    })
    task.promise
      .then(async (doc) => {
        if (cancelled) return
        pdfDoc.current = doc
        v.setDocument(doc)
        linkService.setDocument(doc)
        cb.current.onReady(handle)
        cb.current.onPos(startPage ?? 1, doc.numPages)
        // The tutor's text index: every page's text, extracted once in the background.
        if (cb.current.onText) {
          const texts: string[] = []
          for (let n = 1; n <= doc.numPages && !cancelled; n++) texts.push(await pageText(n))
          if (!cancelled) cb.current.onText(texts)
        }
      })
      .catch((err) => !cancelled && setError(String(err?.message ?? err)))

    return () => {
      cancelled = true
      paint('study-reading', [], owner)
      v.cleanup()
      void task.destroy()
      viewer.current = null
      pdfDoc.current = null
    }
    // The document is fixed for this component (remounted per page).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="pdf-box" ref={box}>
      <div className="pdfViewer" ref={viewerEl} />
      {error && <div className="reader-error">Could not open this PDF: {error}</div>}
    </div>
  )
}
