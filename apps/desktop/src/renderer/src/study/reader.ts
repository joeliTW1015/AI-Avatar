import type { StudyHighlight } from '../../../shared/types'
import type { ReadChunk } from './text'

/** An entry of the document's outline (PDF bookmarks, Markdown headings) */
export interface OutlineItem {
  title: string
  depth: number
  go: () => void
}

/** What the study page can ask of either reader (PDF or Markdown). */
export interface ReaderHandle {
  /** Current page (1-based; Markdown: 1) and page count */
  page(): number
  pages(): number
  /** Go to a page (code: a line) */
  goTo(page: number): void
  /** Change the zoom by steps (PDF) */
  zoom(steps: number): void
  /** Find text (again: next match) */
  find(query: string, again?: boolean): void
  /** The text from the current page to the end, in chunks to read aloud */
  readFrom(): Promise<ReadChunk[]>
  /** Mark the chunk being read (turning to its page); null clears */
  showReading(c: ReadChunk | null): void
  /** Scroll so the highlight is in view (a few lines below the top) */
  showHighlight(h: StudyHighlight): void
  outline(): Promise<OutlineItem[]>
  /** Markdown: scroll position as a fraction of the document */
  scrollFraction(): number
  scrollTo(fraction: number): void
}
