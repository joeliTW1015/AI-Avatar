import type { PermissionMode, SessionMode } from '../../../shared/types'
import { switchView, useStore } from '../store/store'
import { ModelSwitch } from './ModelSwitch'

const MODES: { mode: PermissionMode; label: string; title: string }[] = [
  { mode: 'default', label: 'Ask', title: 'Ask before every tool action' },
  {
    mode: 'acceptEdits',
    label: 'Accept Edits',
    title: 'Accept file edits automatically; ask for everything else'
  },
  { mode: 'plan', label: 'Plan', title: 'Plan only; make no changes' },
  {
    mode: 'auto',
    label: 'Auto',
    title: "A classifier approves or denies each request; you're asked only when it's unsure"
  }
]

const VIEWS: { view: SessionMode; label: string; title: string }[] = [
  {
    view: 'work',
    label: 'Work',
    title: 'Work in the project; Chloe reports in short summaries (Ctrl+J)'
  },
  {
    view: 'chat',
    label: 'Chat',
    title: 'Talk with Chloe directly; she works in a scratch folder (Ctrl+J)'
  }
]

/** Top of the log panel: how Claude runs (mode, model, effort) and what this session has cost. */
export function SessionBar(): React.JSX.Element {
  const mode = useStore((s) => s.mode)
  const view = useStore((s) => s.view)
  const sessionId = useStore((s) => s.sessionId)
  const cost = useStore((s) => s.costUsd)
  const busy = useStore((s) => s.busy)

  const changeMode = async (m: PermissionMode): Promise<void> => {
    const st = useStore.getState()
    const before = st.mode
    st.setMode(m)
    try {
      await window.api.setPermissionMode(m)
    } catch (err) {
      // Auto mode depends on the account and model; fall back to what was set before.
      st.setMode(before)
      const msg = String((err as Error)?.message ?? err).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
      )
      st.pushToast({
        label: 'MODE',
        detail: m === 'auto' ? `Auto mode isn't available here: ${msg}` : msg,
        tone: 'warn'
      })
    }
  }

  return (
    <div className="session-bar">
      <div className="session-row">
        <span className="label">View</span>
        <div className="modes view-switch" role="group" aria-label="Work or chat">
          {VIEWS.map((v) => (
            <button
              key={v.view}
              aria-pressed={view === v.view}
              title={v.title}
              onClick={() => switchView(v.view)}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>
      {view === 'work' ? (
        <div className="session-row">
          <span className="label">Mode</span>
          <div className="modes" role="group" aria-label="Permission mode">
            {MODES.map((m) => (
              <button
                key={m.mode}
                aria-pressed={mode === m.mode}
                title={m.title}
                onClick={() => changeMode(m.mode)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="session-row">
          <span className="label">Chat</span>
          <div className="chat-actions">
            <button
              className="btn"
              disabled={busy}
              title="Clear the conversation and scratch folder and start over (she still remembers you)"
              onClick={() => {
                useStore.getState().reset()
                void window.api.chatNew()
              }}
            >
              New chat
            </button>
            <button
              className="btn-quiet"
              onClick={async () => void window.api.openPath(await window.api.chatFolder())}
            >
              Open folder
            </button>
            <span
              className="chat-mode-note"
              title="Chat mode accepts file edits in its scratch folder automatically"
            >
              Accept Edits
            </span>
          </div>
        </div>
      )}
      <ModelSwitch />
      <div className="session-meta">
        <span>SESSION {sessionId ? sessionId.slice(0, 8) : '—'}</span>
        <span>COST ${cost.toFixed(3)}</span>
      </div>
    </div>
  )
}
