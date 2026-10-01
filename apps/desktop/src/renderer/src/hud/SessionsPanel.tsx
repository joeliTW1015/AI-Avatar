import { useEffect, useMemo, useState } from 'react'
import type { SessionSummary } from '../../../shared/types'
import { restartSession, switchTab, useStore } from '../store/store'

const PER_GROUP = 6

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`
  return new Date(ms).toLocaleDateString()
}

const folderName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p

interface Group {
  cwd: string
  latest: number
  sessions: SessionSummary[]
}

export function SessionsPanel(): React.JSX.Element | null {
  const open = useStore((s) => s.sessionsOpen)
  return open ? <SessionsDrawer /> : null
}

function SessionsDrawer(): React.JSX.Element {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null)
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const currentId = useStore((s) => s.sessionId)
  const currentCwd = useStore((s) => s.cwd)
  const busy = useStore((s) => s.busy)
  const close = (): void => useStore.getState().setSessionsOpen(false)

  const refresh = (): void => {
    void window.api.listSessions().then(setSessions)
  }
  useEffect(refresh, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Escape inside the rename box only cancels the rename.
      if (e.key === 'Escape' && !(e.target as HTMLElement).classList.contains('session-rename')) {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const groups = useMemo<Group[]>(() => {
    const q = query.trim().toLowerCase()
    const byCwd = new Map<string, SessionSummary[]>()
    for (const s of sessions ?? []) {
      if (q && !s.title.toLowerCase().includes(q) && !s.cwd.toLowerCase().includes(q)) continue
      const list = byCwd.get(s.cwd) ?? []
      list.push(s)
      byCwd.set(s.cwd, list)
    }
    // Keep the current folder visible even before it has any saved session.
    if (currentCwd && !byCwd.has(currentCwd) && !q) byCwd.set(currentCwd, [])
    return [...byCwd]
      .map(([cwd, list]) => ({
        cwd,
        sessions: list.sort((a, b) => b.lastModified - a.lastModified),
        latest: cwd === currentCwd ? Infinity : Math.max(0, ...list.map((s) => s.lastModified))
      }))
      .sort((a, b) => b.latest - a.latest)
  }, [sessions, query, currentCwd])

  const openSession = async (s: SessionSummary, newTab = false): Promise<void> => {
    close()
    // Already open in a tab: just show that tab.
    const open = useStore.getState().tabs.find((t) => t.sessionId === s.id)
    if (open) return switchTab(open.id)
    try {
      await window.api.openSession(s.id, s.cwd, newTab)
    } catch (err) {
      const detail = String((err as Error)?.message ?? err).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
      )
      useStore.getState().pushToast({ label: 'OPEN SESSION', detail, tone: 'warn' })
    }
  }
  const newSession = async (cwd: string): Promise<void> => {
    close()
    await restartSession(cwd)
  }
  const addFolder = async (): Promise<void> => {
    const dir = await window.api.pickDirectory()
    if (dir) await newSession(dir)
  }
  const saveRename = async (s: SessionSummary): Promise<void> => {
    const title = renaming?.title.trim()
    setRenaming(null)
    if (!title || title === s.title) return
    await window.api.renameSession(s.id, title, s.cwd)
    refresh()
  }
  const remove = async (s: SessionSummary): Promise<void> => {
    if (confirmDelete !== s.id) {
      setConfirmDelete(s.id)
      return
    }
    setConfirmDelete(null)
    await window.api.deleteSession(s.id, s.cwd)
    refresh()
  }

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Sessions">
        <header className="drawer-head">
          <div>
            <div className="label settings-eyebrow">Sessions</div>
            <h1 className="settings-title">Sessions</h1>
          </div>
          <button className="settings-close" onClick={close}>
            <span className="label">Close · Esc</span>
          </button>
        </header>
        <div className="drawer-tools">
          <input
            className="drawer-search"
            placeholder="Search titles or paths"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
          />
          <button className="btn" onClick={addFolder} disabled={busy}>
            + Open folder
          </button>
        </div>
        <div className="drawer-body">
          {sessions === null && <div className="label drawer-empty">Loading…</div>}
          {sessions !== null && groups.length === 0 && (
            <div className="drawer-empty">No matching sessions.</div>
          )}
          {groups.map((g) => {
            const showAll = expanded.has(g.cwd) || !!query
            const visible = showAll ? g.sessions : g.sessions.slice(0, PER_GROUP)
            return (
              <section
                className="project"
                key={g.cwd}
                data-current={g.cwd === currentCwd ? '1' : '0'}
              >
                <div className="project-head">
                  <div className="project-title">
                    <span className="project-name">{folderName(g.cwd) || '(unknown folder)'}</span>
                    <span className="project-path">{g.cwd}</span>
                  </div>
                  <button
                    className="btn btn-quiet"
                    disabled={busy}
                    onClick={() => newSession(g.cwd)}
                  >
                    + New session
                  </button>
                </div>
                <ul className="session-list">
                  {visible.map((s) => (
                    <li
                      key={s.id}
                      className="session-item"
                      data-current={s.id === currentId ? '1' : '0'}
                    >
                      {renaming?.id === s.id ? (
                        <input
                          className="session-rename"
                          value={renaming.title}
                          autoFocus
                          onChange={(e) => setRenaming({ id: s.id, title: e.target.value })}
                          onBlur={() => void saveRename(s)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void saveRename(s)
                            if (e.key === 'Escape') {
                              e.stopPropagation()
                              setRenaming(null)
                            }
                          }}
                        />
                      ) : (
                        <button
                          className="session-open"
                          disabled={busy && s.id !== currentId}
                          onClick={() => void openSession(s)}
                        >
                          <span className="session-title">{s.title}</span>
                          <span className="session-meta-line">
                            {ago(s.lastModified)}
                            {s.gitBranch && <span className="session-branch">⎇ {s.gitBranch}</span>}
                            {s.id === currentId && <span className="badge">Current</span>}
                          </span>
                        </button>
                      )}
                      <div className="session-actions">
                        {s.id !== currentId && (
                          <button
                            className="btn btn-quiet"
                            title="Open in a new tab, next to the current work"
                            onClick={() => void openSession(s, true)}
                          >
                            New tab
                          </button>
                        )}
                        <button
                          className="btn btn-quiet"
                          onClick={() => setRenaming({ id: s.id, title: s.title })}
                        >
                          Rename
                        </button>
                        {s.id !== currentId && (
                          <button
                            className="btn btn-quiet"
                            data-danger={confirmDelete === s.id ? '1' : '0'}
                            onClick={() => void remove(s)}
                            onBlur={() => confirmDelete === s.id && setConfirmDelete(null)}
                          >
                            {confirmDelete === s.id ? 'Delete?' : 'Delete'}
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
                {!showAll && g.sessions.length > PER_GROUP && (
                  <button
                    className="btn btn-quiet project-more"
                    onClick={() => setExpanded((x) => new Set(x).add(g.cwd))}
                  >
                    Show all {g.sessions.length}
                  </button>
                )}
              </section>
            )
          })}
        </div>
      </aside>
    </div>
  )
}
