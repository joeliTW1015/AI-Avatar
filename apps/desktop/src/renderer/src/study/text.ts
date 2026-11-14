/** A piece of a document read aloud in one go, and where it is */
export interface ReadChunk {
  /** PDF page (1-based); 0 for Markdown */
  page: number
  text: string
}

/** Longest chunk sent to the voice at once (characters): a sentence or a few short ones */
const CHUNK_CHARS = 220

/** Split text into sentences (English and CJK punctuation). */
export function sentences(text: string): string[] {
  const clean = text
    .replace(/-\s*\n\s*(?=\p{Ll})/gu, '') // words hyphenated across lines
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return []
  // Not after abbreviations such as "Fig. 2" or "et al. (2020)".
  return clean
    .split(
      /(?<=[.!?。！？；])(?<!\b(?:Figs?|Tabs?|Eqs?|Secs?|Refs?|No|vs|al|e\.g|i\.e|cf)\.)\s+(?=[\p{Lu}\p{N}("“'\p{Script=Han}])|(?<=[。！？；])/u
    )
    .map((s) => s.trim())
    .filter(Boolean)
}

/** Sentences grouped into chunks of a comfortable length for the voice. */
export function chunk(text: string, page = 0): ReadChunk[] {
  const out: ReadChunk[] = []
  let cur = ''
  for (const s of sentences(text)) {
    // Page numbers, running heads and other scraps aren't worth reading.
    if (s.replace(/[\s\d.,:;()[\]-]/g, '').length < 2) continue
    if (cur && cur.length + s.length + 1 > CHUNK_CHARS) {
      out.push({ page, text: cur })
      cur = s
    } else cur = cur ? `${cur} ${s}` : s
  }
  if (cur) out.push({ page, text: cur })
  return out
}

/**
 * What is said for a chunk: without citations — numeric ([12], [4, 40], [31–33]) and author-year
 * ((Smith et al., 2020; Lee, 2021)) — which only interrupt a sentence read aloud.
 */
export function spoken(text: string): string {
  return text
    .replace(/\s*\[\d+(?:\s*[-–,]\s*\d+)*\]/g, '')
    .replace(/\s*\(([^()]{0,200})\)/g, (m, inner: string) =>
      /\bet al\b|\p{Lu}[\p{L}'-]+,? (?:19|20)\d{2}[a-z]?\b/u.test(inner) ? '' : m
    )
    .replace(/\s+([.,;:!?])/g, '$1')
}

/** Text without whitespace, with each character's text node and offset (for finding passages). */
export interface Flat {
  text: string
  at: { node: Text; offset: number }[]
}

export function flatten(root: Node): Flat {
  const at: Flat['at'] = []
  let text = ''
  // Diagram labels (Mermaid SVG) are drawing, not document text: no highlights or finds in them.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentElement?.closest('.md-mermaid-svg')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
  })
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const s = n.data
    for (let i = 0; i < s.length; i++) {
      if (/\s/.test(s[i])) continue
      text += s[i]
      at.push({ node: n, offset: i })
    }
  }
  return { text, at }
}

/** A Range over flat characters [start, end) */
function rangeOf(flat: Flat, start: number, end: number): Range {
  const a = flat.at[start]
  const b = flat.at[end - 1]
  const range = document.createRange()
  range.setStart(a.node, a.offset)
  range.setEnd(b.node, b.offset + 1)
  return range
}

/** Where a DOM range sits in the flat text (characters without whitespace), and the text there. */
export function flatOffsets(
  root: Node,
  range: Range
): { at: [number, number]; flat: string } | null {
  const flat = flatten(root)
  let start = -1
  let end = -1
  for (let i = 0; i < flat.at.length; i++) {
    const { node, offset } = flat.at[i]
    if (range.comparePoint(node, offset) > 0) break
    // A character is selected when both of its edges are inside the range.
    if (range.comparePoint(node, offset) < 0 || range.comparePoint(node, offset + 1) > 0) continue
    if (start < 0) start = i
    end = i + 1
  }
  return start < 0 ? null : { at: [start, end], flat: flat.text.slice(start, end) }
}

/** Search `needle` in `hay` from `from`; a long one may match by its opening only. */
function search(hay: string, needle: string, from: number): { i: number; len: number } | null {
  let i = hay.indexOf(needle, from)
  let len = needle.length
  // Long passages may not match exactly (ligatures, dropped characters): try the opening words.
  if (i < 0 && needle.length > 24) {
    i = hay.indexOf(needle.slice(0, 24), from)
    len = Math.min(needle.length, hay.length - i)
  }
  return i < 0 ? null : { i, len }
}

/** The passage in an already flattened root (see findRange). */
export function findIn(
  flat: Flat,
  passage: string,
  from = 0
): { range: Range; end: number } | null {
  const needle = passage.replace(/\s+/g, '')
  if (!needle) return null
  const hit = search(flat.text, needle, from)
  if (hit) return { range: rangeOf(flat, hit.i, hit.i + hit.len), end: hit.i + hit.len }
  // Words hyphenated across lines (or the passage dropped such hyphens): compare both sides
  // without a hyphen before a lowercase letter, then map back to the real characters.
  const idx: number[] = []
  let text = ''
  for (let k = 0; k < flat.text.length; k++) {
    if (flat.text[k] === '-' && /\p{Ll}/u.test(flat.text[k + 1] ?? '')) continue
    idx.push(k)
    text += flat.text[k]
  }
  const start = idx.findIndex((k) => k >= from)
  if (start < 0) return null
  const loose = search(text, needle.replace(/-(?=\p{Ll})/gu, ''), start)
  if (!loose) return null
  const a = idx[loose.i]
  const b = idx[loose.i + loose.len - 1] + 1
  return { range: rangeOf(flat, a, b), end: b }
}

/**
 * A DOM Range over `passage` inside `root`, matched ignoring whitespace (a PDF text layer splits
 * lines into separate spans). `from` skips matches before that flat offset; the end offset is
 * returned so the next search can continue after it.
 */
export function findRange(
  root: Node,
  passage: string,
  from = 0
): { range: Range; end: number } | null {
  return findIn(flatten(root), passage, from)
}

/**
 * A stored Markdown highlight in the rendered text: at its saved position when the text there is
 * unchanged (exact, even inside math or lists), else by searching for its text.
 */
export function locate(
  flat: Flat,
  h: { text: string; at?: [number, number]; flat?: string }
): Range | null {
  if (h.at && h.at[1] <= flat.at.length && flat.text.slice(h.at[0], h.at[1]) === h.flat)
    return rangeOf(flat, h.at[0], h.at[1])
  return findIn(flat, h.text)?.range ?? null
}

/**
 * The selected Markdown as readable text: formulas as their LaTeX source ($…$ / $$…$$) instead of
 * KaTeX's hidden MathML plus its glyphs, and blocks (list items, paragraphs) kept apart.
 */
export function readableText(range: Range): string {
  const frag = range.cloneContents()
  for (const k of frag.querySelectorAll('.katex')) {
    const tex = k.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim()
    // Selecting a whole display formula clones it without its .katex-display wrapper.
    const anc = range.commonAncestorContainer
    const display =
      k.parentElement?.classList.contains('katex-display') ||
      !!(anc instanceof Element ? anc : anc.parentElement)?.closest('.katex-display')
    // A selection inside a formula has no source: keep the glyphs it covers.
    k.replaceWith(
      tex
        ? display
          ? ` $$${tex}$$ `
          : `$${tex}$`
        : (k.querySelector('.katex-html')?.textContent ?? '')
    )
  }
  for (const m of frag.querySelectorAll('.katex-mathml')) m.remove()
  for (const b of frag.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,pre'))
    b.append(' ')
  return (frag.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** Each reader's ranges per highlight name (two readers can be on screen side by side) */
const painted = new Map<string, Map<string, Range[]>>()

/**
 * Show ranges with a named CSS highlight (::highlight(name)); an empty list clears them. `owner`
 * keeps the readers of a split view from clearing each other's.
 */
export function paint(name: string, ranges: Range[], owner = ''): void {
  if (!('highlights' in CSS)) return
  const by = painted.get(name) ?? new Map<string, Range[]>()
  painted.set(name, by)
  if (ranges.length) by.set(owner, ranges)
  else by.delete(owner)
  const all = [...by.values()].flat()
  if (!all.length) CSS.highlights.delete(name)
  else CSS.highlights.set(name, new Highlight(...all))
}
