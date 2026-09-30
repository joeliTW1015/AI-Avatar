import type { PermissionMode } from '../../../shared/types'
import { useStore } from '../store/store'
import { ModelSwitch } from './ModelSwitch'

const MODES: { mode: PermissionMode; label: string; title: string }[] = [
  { mode: 'default', label: 'Ask', title: '每個工具操作都先詢問' },
  { mode: 'acceptEdits', label: 'Accept Edits', title: '自動接受檔案編輯，其他仍會詢問' },
  { mode: 'plan', label: 'Plan', title: '只規劃，不執行任何變更' }
]

/** Top of the log panel: how Claude runs (mode, model, effort) and what this session has cost. */
export function SessionBar(): React.JSX.Element {
  const mode = useStore((s) => s.mode)
  const sessionId = useStore((s) => s.sessionId)
  const cost = useStore((s) => s.costUsd)

  const changeMode = async (m: PermissionMode): Promise<void> => {
    useStore.getState().setMode(m)
    await window.api.setPermissionMode(m)
  }

  return (
    <div className="session-bar">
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
      <ModelSwitch />
      <div className="session-meta">
        <span>SESSION {sessionId ? sessionId.slice(0, 8) : '—'}</span>
        <span>COST ${cost.toFixed(3)}</span>
      </div>
    </div>
  )
}
