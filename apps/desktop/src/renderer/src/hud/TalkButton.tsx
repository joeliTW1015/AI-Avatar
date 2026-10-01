import type { SessionMode } from '../../../shared/types'
import { useStore } from '../store/store'
import { toggleTalk } from '../voice/talk'

const TITLES = {
  off: 'Talk mode: speak hands-free; pauses send, she listens again after replying (Ctrl+Shift+M)',
  listening: 'Listening — speak any time; click to stop (Ctrl+Shift+M)',
  capturing: 'Hearing you…',
  transcribing: 'Transcribing…'
}

/** Toggle for talk mode (hands-free conversation). `target`: where speech goes. */
export function TalkButton({ target }: { target: () => SessionMode }): React.JSX.Element | null {
  const enabled = useStore((s) => s.settings?.dictation.enabled ?? false)
  const talk = useStore((s) => s.talk)
  if (!enabled) return null
  return (
    <button
      className="tool-btn talk-btn"
      data-state={talk}
      aria-pressed={talk !== 'off'}
      title={TITLES[talk]}
      aria-label="Talk mode"
      onClick={() => toggleTalk(target)}
    >
      Talk
    </button>
  )
}
