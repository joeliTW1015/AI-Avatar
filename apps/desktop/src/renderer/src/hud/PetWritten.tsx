import { useState } from 'react'
import { splitChatReply } from '../../../shared/chatReply'
import { activePage, useStore, type LogItem } from '../store/store'
import { Markdown } from './Markdown'

type TextItem = Extract<LogItem, { kind: 'text' }>

/** The latest text block of the active page (a stable reference from the store) */
const lastText = (s: ReturnType<typeof useStore.getState>): TextItem | null => {
  for (let i = s.items.length - 1; i >= 0; i--) {
    const it = s.items[i]
    if (it.kind === 'text') return it
  }
  return null
}

/**
 * The pet only shows subtitles; when her chat reply has a written part (commands, code, math),
 * show it in a card so it can be read and copied without opening the full window.
 */
export function PetWritten(): React.JSX.Element | null {
  const chat = useStore((s) => activePage(s)?.mode === 'chat')
  const item = useStore(lastText)
  const [closed, setClosed] = useState<string | null>(null)
  if (!chat || !item || item.streaming || closed === item.id) return null
  const { written } = splitChatReply(item.text)
  if (!written) return null
  return (
    <div className="pet-written">
      <div className="pet-written-head">
        <span className="label">Written</span>
        <button className="btn-quiet" onClick={() => setClosed(item.id)} aria-label="Close">
          ×
        </button>
      </div>
      <div className="pet-written-body entry-text">
        <Markdown text={written} />
      </div>
    </div>
  )
}
