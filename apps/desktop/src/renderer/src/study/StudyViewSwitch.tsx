import { useStore } from '../store/store'

const VIEWS = [
  { v: 'reader', label: 'Reader', title: 'Only the document' },
  { v: 'both', label: 'Both', title: 'Document and chat side by side' },
  { v: 'chat', label: 'Chat', title: 'Only the chat (Chloe back on the stage)' }
] as const

/** Study pages: show the reader, the chat, or both. */
export function StudyViewSwitch(): React.JSX.Element {
  const view = useStore((s) => s.studyView)
  return (
    <div className="modes" role="group" aria-label="Study view">
      {VIEWS.map((x) => (
        <button
          key={x.v}
          aria-pressed={view === x.v}
          title={x.title}
          onClick={() => useStore.getState().setStudyView(x.v)}
        >
          {x.label}
        </button>
      ))}
    </div>
  )
}
