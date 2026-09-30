import type { EffortLevel } from '../../../shared/types'
import { useStore } from '../store/store'

const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max'
}

/** Chat: "follow the work session's model" is an extra choice, stored as an empty setting. */
const SAME = '__same'

/**
 * Model picker and effort level for the visible session; choices persist in settings (chat
 * mode has its own, and can follow the work settings).
 */
export function ModelSwitch(): React.JSX.Element {
  const view = useStore((s) => s.view)
  const chat = view === 'chat'
  const models = useStore((s) => s.models)
  const live = useStore((s) => s.model)
  const workModel = useStore((s) => s.settings?.claude.model ?? '')
  const chatModel = useStore((s) => s.settings?.chat.model ?? '')
  const effort = useStore((s) => (chat ? s.settings?.chat.effort : s.settings?.claude.effort) ?? '')
  const chosen = chat ? chatModel : workModel

  // An empty setting means "Claude Code's default", which the CLI lists as value "default".
  const effective = chat && !chatModel ? workModel : chosen
  const current = models.find((m) => m.value === (effective || 'default')) ?? models[0]
  const efforts = current?.efforts ?? []
  const pick = (v: string): void =>
    void window.api.setModel(v === SAME || v === 'default' ? '' : v, view)
  // In chat, "Default" would be ambiguous next to "Same as Work"; offer concrete models only.
  const options = chat ? models.filter((m) => m.value !== 'default') : models

  return (
    <div className="model-switch">
      <label className="model-select">
        <span className="label">Model</span>
        {models.length ? (
          <select
            value={chat && !chatModel ? SAME : (current?.value ?? '')}
            onChange={(e) => pick(e.target.value)}
            title={current?.description}
          >
            {chat && <option value={SAME}>Same as Work</option>}
            {options.map((m) => (
              <option key={m.value} value={m.value}>
                {m.displayName}
              </option>
            ))}
          </select>
        ) : (
          <span className="model-live">{live ?? '—'}</span>
        )}
      </label>
      {efforts.length > 0 && (
        <div className="effort" role="group" aria-label="Effort">
          <span className="label">Effort</span>
          <div className="modes">
            <button
              aria-pressed={effort === ''}
              onClick={() => void window.api.setEffort('', view)}
              title={chat ? 'Same as the work session' : "The model's default"}
            >
              Auto
            </button>
            {efforts.map((lvl) => (
              <button
                key={lvl}
                aria-pressed={effort === lvl}
                onClick={() => void window.api.setEffort(lvl, view)}
              >
                {EFFORT_LABELS[lvl]}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
