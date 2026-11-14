import { memo, useEffect, useId, useRef, useState } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { prepareMath } from '../hud/mathText'
import { MermaidBlock } from '../hud/MermaidBlock'
import { codeLang, textOf } from '../hud/nodeText'
import type { StudyHighlight } from '../../../shared/types'
import type { OutlineItem, ReaderHandle } from './reader'
import { chunk, findRange, flatten, locate, paint, type ReadChunk } from './text'

/** Text sizes (px) the zoom steps through */
const FONT_STEPS = [11, 12, 13, 14, 15, 16, 18, 20, 23, 26]
const FONT_DEFAULT = 4

/** Blocks that are read aloud one after another */
const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,td,th,figcaption'

/** ```mermaid blocks become diagrams; other code stays as it is */
const COMPONENTS: Components = {
  pre: ({ children }) =>
    codeLang(children) === 'mermaid' ? (
      <MermaidBlock src={textOf(children).replace(/\n$/, '')} />
    ) : (
      <pre>{children}</pre>
    )
}

const Body = memo(function Body({
  text,
  session,
  base
}: {
  text: string
  session: string
  base: string
}) {
  // Relative links and images resolve next to the document (served read-only by main).
  const dir = base ? `${base.split('/').map(encodeURIComponent).join('/')}/` : ''
  const urlTransform = (url: string): string =>
    /^[a-z][a-z0-9+.-]*:|^#|^\/\//i.test(url)
      ? defaultUrlTransform(url)
      : `studydoc://${session}/${dir}${url.replace(/^\.\//, '')}`
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      urlTransform={urlTransform}
      components={COMPONENTS}
    >
      {prepareMath(text)}
    </ReactMarkdown>
  )
})

/**
 * Markdown notes and slides as a page: GitHub-flavoured Markdown with KaTeX math and Mermaid
 * diagrams. Highlights and the sentence being read are drawn with CSS highlights (no change to
 * the rendered text).
 */
export function MdReader({
  text,
  session,
  base,
  startScroll,
  onScroll,
  highlights,
  onReady,
  onPos,
  onHighlightClick
}: {
  text: string
  /** The study session and the document's folder (relative to the studied folder), for the
   *  document-relative image URLs */
  session: string
  base: string
  startScroll?: number
  /** The scroll position (fraction of the document) changed */
  onScroll: (fraction: number) => void
  highlights: StudyHighlight[]
  onReady: (h: ReaderHandle) => void
  onPos: (page: number, pages: number) => void
  onHighlightClick: (id: string, at: { x: number; y: number }) => void
}): React.JSX.Element {
  const owner = useId()
  const [font, setFont] = useState(FONT_DEFAULT)
  const box = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const ranges = useRef<{ id: string; range: Range }[]>([])
  const cb = useRef({ onReady, onPos, onScroll, onHighlightClick })
  useEffect(() => {
    cb.current = { onReady, onPos, onScroll, onHighlightClick }
  })

  // Stored highlights → ranges in the rendered text.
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
  }, [highlights, text, owner])

  useEffect(() => {
    const container = box.current!
    const root = body.current!
    let find = { query: '', hits: [] as Range[], i: -1 }
    let readFrom = 0

    const handle: ReaderHandle = {
      page: () => 1,
      pages: () => 1,
      goTo: () => {},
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
        // From the first block still on screen to the end.
        const top = container.getBoundingClientRect().top
        const blocks = [...root.querySelectorAll<HTMLElement>(BLOCKS)].filter(
          (el) =>
            !el.querySelector(BLOCKS) &&
            !el.closest('.md-mermaid') && // diagram labels aren't read
            el.getBoundingClientRect().bottom > top + 8
        )
        readFrom = 0
        const out: ReadChunk[] = []
        for (const el of blocks) out.push(...chunk(el.textContent ?? '', 0))
        return out
      },
      showReading: (c) => {
        if (!c) {
          paint('study-reading', [], owner)
          return
        }
        const f = findRange(root, c.text, readFrom) ?? findRange(root, c.text)
        paint('study-reading', f ? [f.range] : [], owner)
        if (!f) return
        readFrom = f.end
        const r = f.range.getBoundingClientRect()
        const cr = container.getBoundingClientRect()
        if (r.top < cr.top + 40 || r.bottom > cr.bottom - 60)
          container.scrollBy({ top: r.top - cr.top - cr.height / 3, behavior: 'smooth' })
      },
      showHighlight: (h) => {
        const range = locate(flatten(root), h)
        if (!range) return
        const r = range.getBoundingClientRect()
        const cr = container.getBoundingClientRect()
        container.scrollBy({ top: r.top - cr.top - cr.height / 3, behavior: 'smooth' })
      },
      outline: async () =>
        [...root.querySelectorAll<HTMLElement>('h1,h2,h3')].map((h): OutlineItem => ({
          title: h.textContent ?? '',
          depth: Number(h.tagName[1]) - 1,
          go: () => h.scrollIntoView({ behavior: 'smooth', block: 'start' })
        })),
      scrollFraction: () =>
        container.scrollTop / Math.max(1, container.scrollHeight - container.clientHeight),
      scrollTo: (f) => {
        container.scrollTop = f * (container.scrollHeight - container.clientHeight)
      }
    }
    const onScrolled = (): void =>
      cb.current.onScroll(Math.round(handle.scrollFraction() * 1e4) / 1e4)
    // Let the math and images lay out before restoring the position.
    requestAnimationFrame(() => {
      if (startScroll) handle.scrollTo(startScroll)
      cb.current.onReady(handle)
      cb.current.onPos(1, 1)
      // Remember where the reader is (only after the saved spot was restored).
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
      root.removeEventListener('click', onClick)
      paint('study-reading', [], owner)
      paint('study-find', [], owner)
      paint('study-hl', [], owner)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="md-box" ref={box}>
      <article className="md-page" ref={body} style={{ fontSize: FONT_STEPS[font] }}>
        <Body text={text} session={session} base={base} />
      </article>
    </div>
  )
}
