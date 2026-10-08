import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { StudyHighlight } from '../../../shared/types'
import type { ReaderHandle } from './reader'
import { chunk, findRange, flatten, locate, paint, type ReadChunk } from './text'

/** Larger files are shown without colours (highlighting them would stall the window) */
const MAX_HIGHLIGHT = 400_000
const FONT_STEPS = [11, 12, 13, 14, 15, 16, 18, 20]

const escape = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * Code and plain text, read-only: highlight.js colours (loaded on first use), line numbers,
 * find, highlights and notes anchored to the text like Markdown's.
 */
export function CodeReader({
  text,
  lang,
  startScroll,
  onScroll,
  highlights,
  onReady,
  onPos,
  onHighlightClick
}: {
  text: string
  /** highlight.js language ('' = plain text) */
  lang: string
  startScroll?: number
  onScroll: (fraction: number) => void
  highlights: StudyHighlight[]
  onReady: (h: ReaderHandle) => void
  onPos: (page: number, pages: number) => void
  onHighlightClick: (id: string, at: { x: number; y: number }) => void
}): React.JSX.Element {
  const owner = useId()
  const box = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLElement>(null)
  const ranges = useRef<{ id: string; range: Range }[]>([])
  const [html, setHtml] = useState(() => escape(text))
  const [font, setFont] = useState(3)
  const cb = useRef({ onReady, onPos, onScroll, onHighlightClick })
  useEffect(() => {
    cb.current = { onReady, onPos, onScroll, onHighlightClick }
  })
  const lines = useMemo(() => {
    const n = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
    return Array.from({ length: Math.max(1, n) }, (_, i) => i + 1).join('\n')
  }, [text])

  // Colours: highlight.js is loaded only when a code file is opened.
  useEffect(() => {
    if (!lang || text.length > MAX_HIGHLIGHT) return
    let live = true
    void import('highlight.js').then(({ default: hljs }) => {
      if (!live || !hljs.getLanguage(lang)) return
      setHtml(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value)
    })
    return () => {
      live = false
    }
  }, [text, lang])

  // Stored highlights → ranges in the shown text.
  useEffect(() => {
    const root = body.current
    if (!root) return
    const flat = flatten(root)
    ranges.current = highlights
      .map((h) => ({ id: h.id, range: locate(flat, h) ?? undefined }))
      .filter((x): x is { id: string; range: Range } => !!x.range)
    paint(
      'study-hl',
      ranges.current.map((r) => r.range),
      owner
    )
  }, [highlights, html, owner])

  useEffect(() => {
    const container = box.current!
    const root = body.current!
    let find = { query: '', hits: [] as Range[], i: -1 }
    let readFrom = 0
    const into = (r: DOMRect): void => {
      const cr = container.getBoundingClientRect()
      if (r.top < cr.top + 40 || r.bottom > cr.bottom - 60)
        container.scrollBy({ top: r.top - cr.top - cr.height / 3, behavior: 'smooth' })
    }
    const handle: ReaderHandle = {
      page: () => 1,
      pages: () => 1,
      // Code has no pages: go to a line (search hits).
      goTo: (line) => {
        const lineH = parseFloat(getComputedStyle(root).lineHeight) || 20
        container.scrollTo({ top: Math.max(0, (line - 4) * lineH), behavior: 'smooth' })
      },
      zoom: (steps) => setFont((f) => Math.max(0, Math.min(FONT_STEPS.length - 1, f + steps))),
      find: (query, again) => {
        const q = query.trim()
        if (!again || q !== find.query) {
          const hits: Range[] = []
          let from = 0
          for (
            let f = findRange(root, q, from);
            f && hits.length < 500;
            f = findRange(root, q, from)
          ) {
            hits.push(f.range)
            from = f.end
          }
          find = { query: q, hits, i: -1 }
          paint('study-find', hits, owner)
        }
        if (!find.hits.length) return
        find.i = (find.i + 1) % find.hits.length
        const r = find.hits[find.i].getBoundingClientRect()
        const cr = container.getBoundingClientRect()
        container.scrollBy({ top: r.top - cr.top - cr.height / 3, behavior: 'smooth' })
      },
      readFrom: async () => {
        // From the first line on screen to the end.
        const lineH = parseFloat(getComputedStyle(root).lineHeight) || 20
        const first = Math.max(0, Math.floor((container.scrollTop - 24) / lineH))
        readFrom = 0
        return chunk(text.split('\n').slice(first).join('\n'), 0)
      },
      showReading: (c: ReadChunk | null) => {
        if (!c) return paint('study-reading', [], owner)
        const f = findRange(root, c.text, readFrom) ?? findRange(root, c.text)
        paint('study-reading', f ? [f.range] : [], owner)
        if (!f) return
        readFrom = f.end
        into(f.range.getBoundingClientRect())
      },
      showHighlight: (h) => {
        const range = locate(flatten(root), h)
        if (!range) return
        const r = range.getBoundingClientRect()
        const cr = container.getBoundingClientRect()
        container.scrollBy({ top: r.top - cr.top - cr.height / 3, behavior: 'smooth' })
      },
      outline: async () => [],
      scrollFraction: () =>
        container.scrollTop / Math.max(1, container.scrollHeight - container.clientHeight),
      scrollTo: (f) => {
        container.scrollTop = f * (container.scrollHeight - container.clientHeight)
      }
    }
    const onScrolled = (): void =>
      cb.current.onScroll(Math.round(handle.scrollFraction() * 1e4) / 1e4)
    requestAnimationFrame(() => {
      if (startScroll) handle.scrollTo(startScroll)
      cb.current.onReady(handle)
      cb.current.onPos(1, 1)
      container.addEventListener('scroll', onScrolled, { passive: true })
    })
    // A click on highlighted text opens its note.
    const onClick = (e: MouseEvent): void => {
      if (window.getSelection()?.toString()) return
      const at = document.caretRangeFromPoint(e.clientX, e.clientY)
      if (!at) return
      const hit = ranges.current.find((r) =>
        r.range.isPointInRange(at.startContainer, at.startOffset)
      )
      if (hit) cb.current.onHighlightClick(hit.id, { x: e.clientX, y: e.clientY })
    }
    root.addEventListener('click', onClick)
    return () => {
      container.removeEventListener('scroll', onScrolled)
      root.removeEventListener('click', onClick)
      paint('study-reading', [], owner)
      paint('study-find', [], owner)
      paint('study-hl', [], owner)
    }
    // The text is fixed for this component (remounted when the file changes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="code-box" ref={box}>
      <div className="code-page" style={{ fontSize: FONT_STEPS[font] }}>
        <pre className="code-gutter" aria-hidden="true">
          {lines}
        </pre>
        <pre className="code-text">
          <code ref={body} className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
        </pre>
      </div>
    </div>
  )
}
