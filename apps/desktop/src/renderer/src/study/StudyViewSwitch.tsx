import { useStore } from '../store/store'
import { Icon, type IconName } from './icons'

const VIEWS: { v: 'reader' | 'both' | 'chat'; icon: IconName; title: string }[] = [
  { v: 'reader', icon: 'doc', title: 'Reader only' },
  { v: 'both', icon: 'paneBoth', title: 'Reader and chat side by side' },
  { v: 'chat', icon: 'chat', title: 'Chat only (Chloe back on the stage)' }
]

/** Study pages: show the reader, the chat, or both. */
export function StudyViewSwitch(): React.JSX.Element {
  const view = useStore((s) => s.studyView)
  return (
    <div className="modes icon-modes" role="group" aria-label="Study view">
      {VIEWS.map((x) => (
        <button
          key={x.v}
          aria-pressed={view === x.v}
          title={x.title}
          aria-label={x.title}
          onClick={() => useStore.getState().setStudyView(x.v)}
        >
          <Icon name={x.icon} />
        </button>
      ))}
    </div>
  )
}
