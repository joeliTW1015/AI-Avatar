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
    .replace(/-\n(?=\p{Ll})/gu, '') // words hyphenated across lines
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return []
  return clean
    .split(/(?<=[.!?。！？；])\s+(?=[\p{Lu}\p{N}("“'\p{Script=Han}])|(?<=[。！？；])/u)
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

/** Text without whitespace, with each character's text node and offset (for finding passages). */
interface Flat {
  text: string
  at: { node: Text; offset: number }[]
}

function flatten(root: Node): Flat {
  const at: Flat['at'] = []
  let text = ''
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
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

const squash = (s: string): string => s.replace(/\s+/g, '').replace(/-(?=\p{Ll})/gu, '')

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
  const flat = flatten(root)
  const needle = squash(passage)
  if (!needle) return null
  let i = flat.text.indexOf(needle, from)
  // Long passages may not match exactly (ligatures, dropped characters): try the opening words.
  let len = needle.length
  if (i < 0 && needle.length > 24) {
    i = flat.text.indexOf(needle.slice(0, 24), from)
    len = Math.min(needle.length, flat.text.length - i)
  }
  if (i < 0) return null
  const a = flat.at[i]
  const b = flat.at[Math.min(i + len, flat.at.length) - 1]
  const range = document.createRange()
  range.setStart(a.node, a.offset)
  range.setEnd(b.node, b.offset + 1)
  return { range, end: i + len }
}

/** Show ranges with a named CSS highlight (::highlight(name)); an empty list clears it. */
export function paint(name: string, ranges: Range[]): void {
  if (!('highlights' in CSS)) return
  if (!ranges.length) CSS.highlights.delete(name)
  else CSS.highlights.set(name, new Highlight(...ranges))
}
