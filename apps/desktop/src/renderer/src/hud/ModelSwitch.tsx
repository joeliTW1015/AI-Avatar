import type { ChatSource, EffortLevel, WorkEngine } from '../../../shared/types'
import { activePage, useStore } from '../store/store'
import { errText } from './tabs'

const SOURCE_LABELS: Record<ChatSource, string> = {
  gemini: 'Gemini',
  claude: 'Claude',
  local: 'Local'
}

const ENGINE_LABELS: Record<WorkEngine, string> = {
  agy: 'Antigravity',
  claude: 'Claude Code',
  omp: 'OMP (local)',
  opencode: 'OpenCode'
}

const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max'
}

/**
 * Model picker and effort level of the page on screen. Each session remembers its own; empty
 * means the app default (Settings → Claude Code, or the chat default for chat pages).
 */
export function ModelSwitch(): React.JSX.Element {
  const page = useStore(activePage)
  const models = useStore((s) => s.models)
  const live = useStore((s) => s.model)
  const source = page?.mode === 'chat' ? page.source : undefined
  const appModel = useStore((s) => {
    if (source === 'gemini') return s.settings?.chat.geminiModel || s.settings?.llm.model || ''
    if (source === 'local') return s.settings?.local.model ?? ''
    // Other agents pick their own default model.
    if (page?.backend === 'acp') return ''
    const own =
      page?.mode === 'chat' ? s.settings?.chat : page?.mode === 'study' ? s.settings?.study : null
    return own?.model || s.settings?.claude.model || ''
  })
  const engine = page && page.mode !== 'chat' ? page.engine : undefined
  const pickEngine = (v: string): void =>
    void window.api
      .setEngine(v as WorkEngine, page?.id)
      .catch((err) =>
        useStore.getState().pushToast({ label: 'ENGINE', detail: errText(err), tone: 'warn' })
      )
  const pickSource = (v: string): void =>
    void window.api
      .setChatSource(v as ChatSource, page?.id)
      .catch((err) =>
        useStore.getState().pushToast({ label: 'SOURCE', detail: errText(err), tone: 'warn' })
      )
  const chosen = page?.model ?? ''
  const effort = page?.effort ?? ''
  const ultra = !!page?.ultracode
  const toggleUltra = (): void =>
    void window.api
      .setUltracode(!ultra, page?.id)
      .catch((err) =>
        useStore.getState().pushToast({ label: 'ULTRACODE', detail: errText(err), tone: 'warn' })
      )
  const learning = useStore((s) => s.settings?.chat.englishLearning ?? false)

  // An empty choice means the app default, which the CLI lists as value "default".
  const effective = chosen || appModel
  const current = models.find((m) => m.value === (effective || 'default')) ?? models[0]
  const efforts = current?.efforts ?? []
  const defaultName = models.find((m) => m.value === (appModel || 'default'))?.displayName
  const pick = (v: string): void => void window.api.setModel(v === 'default' ? '' : v, page?.id)

  return (
    <div className="model-switch">
      {engine && (
        <label className="model-select">
          <span className="label">Engine</span>
          <select
            value={engine}
            onChange={(e) => pickEngine(e.target.value)}
            title="Which coding agent runs this page (each keeps its own conversation)"
          >
            {(Object.keys(ENGINE_LABELS) as WorkEngine[]).map((k) => (
              <option key={k} value={k}>
                {ENGINE_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      {source && (
        <label className="model-select">
          <span className="label">Source</span>
          <select
            value={source}
            onChange={(e) => pickSource(e.target.value)}
            title="Who answers this chat page"
          >
            {(Object.keys(SOURCE_LABELS) as ChatSource[]).map((k) => (
              <option key={k} value={k}>
                {SOURCE_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="model-select">
        <span className="label">Model</span>
        {models.length ? (
          <select
            value={chosen || 'default'}
            onChange={(e) => pick(e.target.value)}
            title={current?.description}
          >
            <option value="default">Default{defaultName ? ` (${defaultName})` : ''}</option>
            {models
              .filter((m) => m.value !== 'default')
              .map((m) => (
                <option key={m.value} value={m.value}>
                  {m.displayName}
                </option>
              ))}
          </select>
        ) : (
          <span className="model-live">{live ?? '—'}</span>
        )}
      </label>
      {page?.mode === 'chat' && (
        <div className="modes">
          <button
            className="learning-toggle"
            aria-pressed={learning}
            title="Keep dictation as spoken and have Chloe correct your grammar and word choice"
            onClick={() => void window.api.updateSettings({ chat: { englishLearning: !learning } })}
          >
            English Learning
          </button>
        </div>
      )}
      {efforts.length > 0 && (
        <div className="effort" role="group" aria-label="Effort">
          <span className="label">Effort</span>
          <div className="modes">
            <button
              aria-pressed={effort === ''}
              onClick={() => void window.api.setEffort('', page?.id)}
              title="The app default"
            >
              Auto
            </button>
            {efforts.map((lvl) => (
              <button
                key={lvl}
                aria-pressed={effort === lvl}
                onClick={() => void window.api.setEffort(lvl, page?.id)}
              >
                {EFFORT_LABELS[lvl]}
              </button>
            ))}
            {page?.mode === 'work' && page.backend === 'claude' && (
              <button
                data-ultra=""
                aria-pressed={ultra}
                onClick={toggleUltra}
                title="Ultracode: Claude runs many agents in parallel (Workflow tool). Uses far more of your plan."
              >
                Ultra
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
