import type { PermissionMode } from '../../../shared/types'
import { activePage, useStore } from '../store/store'
import { MODE_NAME, fileName } from './sessionText'
import { FilesMenu } from './FilesMenu'
import { errText } from './tabs'
import { StudyViewSwitch } from '../study/StudyViewSwitch'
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

/**
 * Top of the log panel: which session this page is (mode, name, folder or document), how
 * Claude runs in it (permission mode for work, model, effort) and what it has cost.
 */
export function SessionBar(): React.JSX.Element {
  const mode = useStore((s) => s.mode)
  const page = useStore(activePage)
  const sessionId = useStore((s) => s.sessionId)
  const cost = useStore((s) => s.costUsd)
  const kind = page?.mode ?? 'work'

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
      <div className="session-row session-head">
        <span className="session-kind label" data-mode={kind}>
          {MODE_NAME[kind]}
        </span>
        <span className="session-name" title={page?.name}>
          {page?.name ?? '—'}
        </span>
        <button
          className="btn-quiet session-where"
          title={`${page?.doc ?? page?.folder ?? page?.cwd ?? ''}\nOpen ${page?.doc ? 'the document' : 'the folder'}`}
          onClick={() => {
            const p = page?.doc ?? page?.folder ?? page?.cwd
            if (p) void window.api.openPath(p)
          }}
        >
          {page?.doc ? fileName(page.doc) : (page?.folder ?? page?.cwd ?? '')}
        </button>
        {kind === 'work' && page && (
          <button
            className="btn-quiet"
            title={
              'Continue this conversation in a terminal (claude --resume)\nFor terminal-only commands such as /remote-control. The app steps back until you send a message here again.'
            }
            onClick={() =>
              void window.api
                .openInTerminal(page.id)
                .then((term) =>
                  useStore.getState().pushToast({
                    label: 'TERMINAL',
                    detail: `Opened in ${term}. Type /rc there for Remote Control.`,
                    tone: 'info'
                  })
                )
                .catch((err) =>
                  useStore
                    .getState()
                    .pushToast({ label: 'TERMINAL', detail: errText(err), tone: 'warn' })
                )
            }
          >
            Terminal
          </button>
        )}
        {kind !== 'work' && page && <FilesMenu page={page.id} />}
        {kind !== 'work' && page && (
          <button
            className="btn-quiet"
            title={`Open this session's folder\n${page.cwd}`}
            onClick={() => void window.api.openPath(page.cwd)}
          >
            Folder
          </button>
        )}
      </div>
      {kind === 'work' ? (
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
          <span className="label">Mode</span>
          {kind === 'study' && <StudyViewSwitch />}
          <span
            className="chat-mode-note"
            title={`${MODE_NAME[kind]} pages accept file edits in their own folder automatically`}
          >
            Accept Edits
          </span>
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
