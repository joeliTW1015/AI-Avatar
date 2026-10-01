import { logOf, switchTab, useStore } from '../store/store'
import { closeTab, newTab } from './tabs'

type TabState = 'idle' | 'working' | 'alert' | 'unread'

const STATE_TEXT: Record<TabState, string> = {
  idle: '',
  working: 'Working',
  alert: 'Needs approval',
  unread: 'Finished'
}

/**
 * Project tabs above the log: one Claude Code session per tab, all running at once. A dot shows
 * what each is doing — amber working, red waiting for approval, blue finished while you were away.
 */
export function TabStrip(): React.JSX.Element | null {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTab)
  const chat = useStore((s) => s.view === 'chat')
  // One string for every tab's state keeps the selector stable.
  const states = useStore((s) =>
    s.tabs
      .map((t) => {
        if (s.permissions.some((p) => p.tab === t.id)) return 'alert'
        const log = logOf(s, t.id)
        return log.busy ? 'working' : log.unread ? 'unread' : 'idle'
      })
      .join(',')
  ).split(',') as TabState[]

  if (!tabs.length || chat) return null
  return (
    <div className="tab-strip" role="tablist" aria-label="Project tabs">
      {tabs.map((t, i) => (
        <div className="tab-item" key={t.id} data-active={t.id === active ? '1' : '0'}>
          <button
            role="tab"
            aria-selected={t.id === active}
            className="tab"
            title={`${t.cwd}${t.sessionId ? `\nSession ${t.sessionId.slice(0, 8)}` : ''}${
              STATE_TEXT[states[i]] ? `\n${STATE_TEXT[states[i]]}` : ''
            }\nCtrl+${i + 1}`}
            onClick={() => switchTab(t.id)}
          >
            <span className="tab-dot" data-state={states[i]} aria-hidden="true" />
            <span className="tab-name">{t.name}</span>
          </button>
          <button
            className="tab-close"
            aria-label={`Close ${t.name}`}
            title="Close tab (Ctrl+W)"
            onClick={() => void closeTab(t.id)}
          >
            ×
          </button>
        </div>
      ))}
      <button
        className="tab-new"
        aria-label="New tab"
        title="New tab: pick a project folder (Ctrl+T opens one in this folder)"
        onClick={() => void newTab()}
      >
        +
      </button>
    </div>
  )
}
