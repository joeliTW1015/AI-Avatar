import { useEffect, useMemo, useState } from 'react'
import type { AppSession, SessionMode } from '../../../shared/types'
import { openSession, useStore } from '../store/store'
import { MODE_MARK, MODE_NAME, ago, fileName, whereOf } from './sessionText'
import { errText } from './tabs'
import { CyberLifeLogo } from './CyberLifeLogo'
import { Decode } from './Decode'

const ORDER: SessionMode[] = ['work', 'chat', 'study']

/** What deleting a session removes, spelled out before it happens */
const DELETES: Record<SessionMode, string> = {
  work: 'Deletes the conversation. The project folder is not touched.',
  chat: "Deletes the conversation and the chat's folder with every file in it.",
  study:
    "Deletes the conversation and the session's folder (notes, quiz, text index). The document and its highlights stay."
}

export function SessionsPanel(): React.JSX.Element | null {
  const open = useStore((s) => s.sessionsOpen)
  return open ? <SessionsDrawer /> : null
}

/** Every session the app keeps, by mode: open, rename or delete them. */
function SessionsDrawer(): React.JSX.Element {
  const [sessions, setSessions] = useState<AppSession[] | null>(null)
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const pages = useStore((s) => s.tabs)
  const activeTab = useStore((s) => s.activeTab)
  const close = (): void => useStore.getState().setSessionsOpen(false)
  const onPage = new Map(pages.map((p) => [p.appSessionId, p.id]))

  const refresh = (): void => {
    void window.api.appSessions().then(setSessions)
  }
  useEffect(refresh, [pages])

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

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const hit = (s: AppSession): boolean =>
      !q || s.name.toLowerCase().includes(q) || whereOf(s).toLowerCase().includes(q)
    return ORDER.map((mode) => ({
      mode,
      items: (sessions ?? []).filter((s) => s.mode === mode && hit(s))
    })).filter((g) => g.items.length || !q)
  }, [sessions, query])

  const show = async (s: AppSession): Promise<void> => {
    close()
    try {
      await openSession(s.id)
    } catch (err) {
      useStore.getState().pushToast({ label: 'OPEN SESSION', detail: errText(err), tone: 'warn' })
    }
  }
  const saveRename = async (s: AppSession): Promise<void> => {
    const name = renaming?.name.trim()
    setRenaming(null)
    if (!name || name === s.name) return
    await window.api.renameAppSession(s.id, name)
    refresh()
  }
  const remove = async (s: AppSession): Promise<void> => {
    if (confirmDelete !== s.id) {
      setConfirmDelete(s.id)
      return
    }
    setConfirmDelete(null)
    try {
      await window.api.deleteAppSession(s.id)
    } catch (err) {
      useStore.getState().pushToast({ label: 'DELETE', detail: errText(err), tone: 'warn' })
    }
    refresh()
  }

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Sessions">
        <header className="drawer-head">
          <div>
            <div className="label settings-eyebrow">
              <CyberLifeLogo variant="mark" className="eyebrow-mark" />
              <Decode text="Sessions" />
            </div>
            <h1 className="settings-title">Sessions</h1>
          </div>
          <button className="settings-close" onClick={close}>
            <span className="label">Close · Esc</span>
          </button>
        </header>
        <div className="drawer-tools">
          <input
            className="drawer-search"
            placeholder="Search names, folders or documents"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            className="btn"
            onClick={() => {
              close()
              useStore.getState().setNewPageOpen(true)
            }}
          >
            + New page
          </button>
        </div>
        <div className="drawer-body">
          {sessions === null && <div className="label drawer-empty">Loading…</div>}
          {sessions !== null && query.trim() && groups.every((g) => !g.items.length) && (
            <div className="drawer-empty">No matching sessions.</div>
          )}
          {groups.map((g) => (
            <section className="project" key={g.mode} data-mode={g.mode}>
              <div className="project-head">
                <div className="project-title">
                  <span className="project-name">
                    <span className="tab-mode">{MODE_MARK[g.mode]}</span> {MODE_NAME[g.mode]}
                  </span>
                  <span className="project-path">
                    {g.items.length} {g.items.length === 1 ? 'session' : 'sessions'}
                  </span>
                </div>
              </div>
              {g.items.length === 0 && <div className="drawer-empty">None yet.</div>}
              <ul className="session-list">
                {g.items.map((s) => {
                  const page = onPage.get(s.id)
                  return (
                    <li
                      key={s.id}
                      className="session-item"
                      data-current={page && page === activeTab ? '1' : '0'}
                    >
                      {renaming?.id === s.id ? (
                        <input
                          className="session-rename"
                          value={renaming.name}
                          autoFocus
                          onChange={(e) => setRenaming({ id: s.id, name: e.target.value })}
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
                          title={whereOf(s)}
                          onClick={() => void show(s)}
                        >
                          <span className="session-title">{s.name}</span>
                          <span className="session-meta-line">
                            {ago(s.lastUsedAt)}
                            <span className="session-branch">{fileName(whereOf(s))}</span>
                            {page && (
                              <span className="badge">
                                {page === activeTab ? 'On screen' : 'Open'}
                              </span>
                            )}
                          </span>
                        </button>
                      )}
                      <div className="session-actions">
                        <button
                          className="btn btn-quiet"
                          onClick={() => setRenaming({ id: s.id, name: s.name })}
                        >
                          Rename
                        </button>
                        <button
                          className="btn btn-quiet"
                          data-danger={confirmDelete === s.id ? '1' : '0'}
                          title={DELETES[s.mode]}
                          onClick={() => void remove(s)}
                          onBlur={() => confirmDelete === s.id && setConfirmDelete(null)}
                        >
                          {confirmDelete === s.id ? 'Delete?' : 'Delete'}
                        </button>
                      </div>
                      {confirmDelete === s.id && (
                        <div className="session-delete-note">{DELETES[s.mode]}</div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      </aside>
    </div>
  )
}
