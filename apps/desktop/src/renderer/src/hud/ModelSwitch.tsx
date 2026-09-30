import type { EffortLevel } from '../../../shared/types'
import { useStore } from '../store/store'

const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max'
}

/** Model picker and effort level for the running session; choices persist in settings. */
export function ModelSwitch(): React.JSX.Element {
  const models = useStore((s) => s.models)
  const live = useStore((s) => s.model)
  const chosen = useStore((s) => s.settings?.claude.model ?? '')
  const effort = useStore((s) => s.settings?.claude.effort ?? '')

  // An empty setting means "Claude Code's default", which the CLI lists as value "default".
  const current = models.find((m) => m.value === (chosen || 'default')) ?? models[0]
  const efforts = current?.efforts ?? []

  return (
    <div className="model-switch">
      <label className="model-select">
        <span className="label">Model</span>
        {models.length ? (
          <select
            value={current?.value ?? ''}
            onChange={(e) =>
              void window.api.setModel(e.target.value === 'default' ? '' : e.target.value)
            }
            title={current?.description}
          >
            {models.map((m) => (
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
              onClick={() => void window.api.setEffort('')}
              title="模型預設"
            >
              Auto
            </button>
            {efforts.map((lvl) => (
              <button
                key={lvl}
                aria-pressed={effort === lvl}
                onClick={() => void window.api.setEffort(lvl)}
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
