import type { Attachment, TabInfo } from '../../../shared/types'
import { useStore } from '../store/store'

/** The line every study question starts with, so the tutor knows where the user is */
export function readingPrefix(page: TabInfo, pos: { page: number; pages: number } | null): string {
  const name = (page.doc ?? '').split(/[\\/]/).pop() ?? ''
  const where = pos && pos.pages > 1 ? `, page ${pos.page}/${pos.pages}` : ''
  return `[Reading: ${name}${where}]\n`
}

/** Send a message to a study page's chat (with the reading position); shows the chat if hidden. */
export function ask(page: TabInfo, text: string, attachments?: Attachment[]): void {
  const st = useStore.getState()
  if (st.studyView === 'reader') st.setStudyView('both')
  void window.api.send(readingPrefix(page, st.studyPos) + text, attachments, page.id)
}
