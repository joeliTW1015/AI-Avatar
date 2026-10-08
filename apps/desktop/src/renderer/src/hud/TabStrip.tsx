import { useEffect, useRef } from 'react'
import { logOf, switchTab, useStore } from '../store/store'
import { MODE_MARK, MODE_NAME } from './sessionText'
import { closeTab } from './tabs'

type TabState = 'idle' | 'working' | 'alert' | 'unread'

const STATE_TEXT: Record<TabState, string> = {
  idle: '',
  working: 'Working',
  alert: 'Needs approval',
  unread: 'Finished'
}

/**
 * Pages above the log: one session each (work, chat or study), all running at once. The mode
 * mark says what kind; a dot shows what each is doing — amber working, red waiting for approval,
 * blue finished while you were away.
 */
export function TabStrip(): React.JSX.Element | null {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTab)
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

  // Too many pages for the width: the list scrolls, and the active one stays in view.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current
      ?.querySelector('[data-active="1"]')
      ?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [active, tabs.length])

  return (
    <div className="tab-strip" role="tablist" aria-label="Pages">
      <div className="tab-list" ref={list}>
        {tabs.map((t, i) => (
          <div className="tab-item" key={t.id} data-active={t.id === active ? '1' : '0'}>
            <button
              role="tab"
              aria-selected={t.id === active}
              className="tab"
              data-mode={t.mode}
              title={`${MODE_NAME[t.mode]} · ${t.name}\n${t.doc ?? t.folder ?? t.cwd}${
                STATE_TEXT[states[i]] ? `\n${STATE_TEXT[states[i]]}` : ''
              }\nCtrl+${i + 1}`}
              onClick={() => switchTab(t.id)}
            >
              <span className="tab-mode" aria-hidden="true">
                {MODE_MARK[t.mode]}
              </span>
              <span className="tab-dot" data-state={states[i]} aria-hidden="true" />
              <span className="tab-name">{t.name}</span>
            </button>
            <button
              className="tab-close"
              aria-label={`Close ${t.name}`}
              title="Close page (Ctrl+W) · the session stays in Sessions"
              onClick={() => void closeTab(t.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <button
        className="tab-new"
        aria-label="New page"
        title="New page: open a session or create one (Ctrl+T)"
        onClick={() => useStore.getState().setNewPageOpen(true)}
      >
        +
      </button>
    </div>
  )
}
