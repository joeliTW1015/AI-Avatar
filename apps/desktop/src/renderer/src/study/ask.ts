import type { Attachment, TabInfo } from '../../../shared/types'
import { useStore, type StudyFocus } from '../store/store'

/** "path, page N/M" (no page for one-page documents); brackets would end the prefix line */
const where = (rel: string, page: number, pages: number): string =>
  `${rel.replace(/[[\]\n]/g, ' ')}${pages > 1 ? `, page ${page}/${pages}` : ''}`

/** The line every study question starts with, so the tutor knows which file and where */
export function readingPrefix(page: TabInfo, focus: StudyFocus | null): string {
  if (!focus) {
    const name = (page.doc ?? '').split(/[\\/]/).pop() ?? ''
    return name ? `[Reading: ${where(name, 1, 1)}]\n` : ''
  }
  const beside = focus.beside
    ? ` | beside: ${where(focus.beside.rel, focus.beside.page, focus.beside.pages)}`
    : ''
  return `[Reading: ${where(focus.rel, focus.page, focus.pages)}${beside}]\n`
}

/** Send a message to a study page's chat (with the reading position); shows the chat if hidden. */
export function ask(page: TabInfo, text: string, attachments?: Attachment[]): void {
  const st = useStore.getState()
  if (st.studyView === 'reader') st.setStudyView('both')
  void window.api.send(readingPrefix(page, st.studyFocus) + text, attachments, page.id)
}
