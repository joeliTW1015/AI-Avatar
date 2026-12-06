import { useEffect, useMemo, useState } from 'react'
import { CyberLifeLogo } from './CyberLifeLogo'
import type { AppSession, SessionMode, SessionSummary } from '../../../shared/types'
import { activePage, openSession, useStore } from '../store/store'
import { MODE_MARK, MODE_NAME, ago, fileName, whereOf } from './sessionText'
import { errText } from './tabs'
import { Decode } from './Decode'

const MODES: { mode: SessionMode; hint: string }[] = [
  {
    mode: 'work',
    hint: 'A coding agent (Antigravity, OpenCode, OMP or Claude Code) works in a project folder; Chloe comments on what it did.'
  },
  {
    mode: 'chat',
    hint: 'Talk with Chloe. She looks things up on the web and uses tools only when needed; files go to the chat’s own folder.'
  },
  {
    mode: 'study',
    hint: 'Read a folder of material (or one file) beside a tutor chat: PDF, Markdown, code, text, pictures — translate, explain, highlight, quiz.'
  }
]

const stem = (p: string): string => fileName(p).replace(/\.[^.]+$/, '')

/** The log panel when every page is closed: where to go next. */
export function NoPage(): React.JSX.Element {
  const st = useStore.getState
  return (
    <div className="log no-page">
      <div className="log-empty">
        <CyberLifeLogo variant="mark" className="log-empty-mark" />
        <span className="label">No page open</span>
        <span>Open a session or create a new one.</span>
        <div className="no-page-actions">
          <button className="btn btn-primary" onClick={() => st().setNewPageOpen(true)}>
            New page · Ctrl+T
          </button>
          <button className="btn" onClick={() => st().setSessionsOpen(true)}>
            Sessions · Ctrl+O
          </button>
        </div>
      </div>
    </div>
  )
}

export function NewPageDialog(): React.JSX.Element | null {
  const open = useStore((s) => s.newPageOpen)
  return open ? <NewPagePanel /> : null
}

/**
 * New page: open a session that isn't on a page (or adopt a Claude Code session started in a
 * terminal), or create one — it must have a name and a mode; work needs a folder, study a
 * document.
 */
function NewPagePanel(): React.JSX.Element {
  const pages = useStore((s) => s.tabs)
  const current = useStore(activePage)
  const [sessions, setSessions] = useState<AppSession[] | null>(null)
  const [tab, setTab] = useState<'open' | 'new'>('new')
  const [query, setQuery] = useState('')
  const [importable, setImportable] = useState<SessionSummary[] | null>(null)
  const [adopting, setAdopting] = useState<{ id: string; name: string } | null>(null)
  /** What the user typed; null until then, and the name follows the chosen folder / file */
  const [typed, setTyped] = useState<string | null>(null)
  const [mode, setMode] = useState<SessionMode>('work')
  const [folder, setFolder] = useState(current?.mode === 'work' ? current.cwd : '')
  const [doc, setDoc] = useState('')
  /** Study: a folder (VS Code style, many files) or one file */
  const [studyFolder, setStudyFolder] = useState('')
  const [studyKind, setStudyKind] = useState<'folder' | 'file'>('folder')
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const close = (): void => useStore.getState().setNewPageOpen(false)
  const picked = mode === 'work' ? folder : studyKind === 'folder' ? studyFolder : doc
  const name =
    typed ??
    (picked ? (mode === 'study' && studyKind === 'file' ? stem(picked) : fileName(picked)) : '')

  useEffect(() => {
    void window.api.appSessions().then((list) => {
      setSessions(list)
      const onPage = new Set(useStore.getState().tabs.map((p) => p.appSessionId))
      if (list.some((s) => !onPage.has(s.id))) setTab('open')
    })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (adopting) setAdopting(null)
      else close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [adopting])

  const closed = useMemo(() => {
    const onPage = new Set(pages.map((p) => p.appSessionId))
    const q = query.trim().toLowerCase()
    return (sessions ?? []).filter(
      (s) =>
        !onPage.has(s.id) &&
        (!q || s.name.toLowerCase().includes(q) || whereOf(s).toLowerCase().includes(q))
    )
  }, [sessions, pages, query])

  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setWorking(true)
    setError(null)
    try {
      await fn()
      close()
    } catch (err) {
      setError(errText(err))
      setWorking(false)
    }
  }

  const create = (): Promise<void> =>
    run(async () => {
      const page = await window.api.createSession({
        name: name.trim(),
        mode,
        ...(mode === 'work' ? { cwd: folder } : {}),
        ...(mode === 'study' ? (studyKind === 'folder' ? { folder: studyFolder } : { doc }) : {})
      })
      useStore.getState().showTab(page)
    })

  const adopt = async (s: SessionSummary): Promise<void> => {
    // A transcript whose folder can't be found: ask which project it belongs to.
    const cwd = s.cwd || (await window.api.pickDirectory())
    if (!cwd) return
    await run(async () => {
      const page = await window.api.createSession({
        name: adopting?.name.trim() || s.title.slice(0, 40),
        mode: 'work',
        cwd,
        claudeSessionId: s.id
      })
      useStore.getState().showTab(page)
    })
  }

  const loadImportable = (): void => {
    if (importable === null) void window.api.listImportable().then(setImportable)
  }

  const valid =
    !!name.trim() &&
    (mode !== 'work' || !!folder) &&
    (mode !== 'study' || !!(studyKind === 'folder' ? studyFolder : doc)) &&
    !working
  const q = query.trim().toLowerCase()
  const importHits = (importable ?? []).filter(
    (s) => !q || s.title.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q)
  )

  return (
    <div
      className="settings-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="New page"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <div className="new-page">
        <header className="settings-head">
          <div>
            <div className="label settings-eyebrow">
              <Decode text="New page" />
            </div>
            <h1 className="settings-title">Open a session or create one</h1>
          </div>
          <button className="settings-close" onClick={close}>
            <span className="label">Close · Esc</span>
          </button>
        </header>
        <div className="new-page-tabs modes" role="tablist">
          <button role="tab" aria-pressed={tab === 'open'} onClick={() => setTab('open')}>
            Open existing
          </button>
          <button role="tab" aria-pressed={tab === 'new'} onClick={() => setTab('new')}>
            New session
          </button>
        </div>

        {tab === 'open' ? (
          <div className="new-page-body">
            <input
              className="drawer-search"
              placeholder="Search names, folders or documents"
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
            />
            {sessions === null && <div className="label drawer-empty">Loading…</div>}
            {sessions !== null && !closed.length && (
              <div className="drawer-empty">
                Every session is already on a page.{' '}
                <button className="btn-quiet" onClick={() => setTab('new')}>
                  Create one
                </button>
              </div>
            )}
            <ul className="pick-list">
              {closed.map((s) => (
                <li key={s.id}>
                  <button
                    className="pick-row"
                    disabled={working}
                    onClick={() => void run(() => openSession(s.id))}
                    title={whereOf(s)}
                  >
                    <span className="tab-mode" data-mode={s.mode}>
                      {MODE_MARK[s.mode]}
                    </span>
                    <span className="pick-name">{s.name}</span>
                    <span className="pick-where">{fileName(whereOf(s))}</span>
                    <span className="pick-when">{ago(s.lastUsedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
            <details className="pick-import" onToggle={loadImportable}>
              <summary className="label">Claude Code sessions not in the app</summary>
              <p className="field-hint">
                Sessions started elsewhere (e.g. in a terminal). Name one to add it as a Work
                session.
              </p>
              {importable === null && <div className="label drawer-empty">Loading…</div>}
              {importable !== null && !importHits.length && (
                <div className="drawer-empty">None.</div>
              )}
              <ul className="pick-list">
                {importHits.slice(0, 60).map((s) =>
                  adopting?.id === s.id ? (
                    <li key={s.id} className="pick-adopt">
                      <input
                        className="session-rename"
                        value={adopting.name}
                        autoFocus
                        placeholder="Session name"
                        onChange={(e) => setAdopting({ id: s.id, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && adopting.name.trim()) void adopt(s)
                        }}
                      />
                      <button
                        className="btn btn-primary"
                        disabled={!adopting.name.trim() || working}
                        onClick={() => void adopt(s)}
                      >
                        Add
                      </button>
                    </li>
                  ) : (
                    <li key={s.id}>
                      <button
                        className="pick-row"
                        title={`${s.cwd}\n${s.title}`}
                        onClick={() => setAdopting({ id: s.id, name: '' })}
                      >
                        <span className="tab-mode">W</span>
                        <span className="pick-name">{s.title}</span>
                        <span className="pick-where">
                          {s.cwd ? fileName(s.cwd) : 'folder unknown'}
                        </span>
                        <span className="pick-when">{ago(s.lastModified)}</span>
                      </button>
                    </li>
                  )
                )}
              </ul>
            </details>
          </div>
        ) : (
          <div className="new-page-body">
            <label className="field">
              <span className="label">Name</span>
              <input
                className="field-input"
                value={name}
                autoFocus
                placeholder="e.g. Thesis code, Weekend chat, ML lecture 5"
                maxLength={80}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && valid) void create()
                }}
              />
            </label>
            <div className="field">
              <span className="label">Mode</span>
              <div className="modes mode-pick" role="group" aria-label="Mode">
                {MODES.map((m) => (
                  <button
                    key={m.mode}
                    aria-pressed={mode === m.mode}
                    onClick={() => setMode(m.mode)}
                  >
                    <span className="tab-mode">{MODE_MARK[m.mode]}</span> {MODE_NAME[m.mode]}
                  </button>
                ))}
              </div>
              <p className="field-hint">{MODES.find((m) => m.mode === mode)?.hint}</p>
            </div>
            {mode === 'work' && (
              <div className="field">
                <span className="label">Project folder</span>
                <div className="path-pick">
                  <span className="path-value">{folder || 'None chosen'}</span>
                  <button
                    className="btn"
                    onClick={async () => {
                      const dir = await window.api.pickDirectory()
                      if (dir) setFolder(dir)
                    }}
                  >
                    Choose…
                  </button>
                </div>
              </div>
            )}
            {mode === 'study' && (
              <div className="field">
                <span className="label">Read</span>
                <div className="modes study-kind-pick" role="group" aria-label="Folder or file">
                  <button
                    aria-pressed={studyKind === 'folder'}
                    onClick={() => setStudyKind('folder')}
                  >
                    Folder
                  </button>
                  <button aria-pressed={studyKind === 'file'} onClick={() => setStudyKind('file')}>
                    File
                  </button>
                </div>
                <div className="path-pick">
                  <span className="path-value">
                    {studyKind === 'folder'
                      ? studyFolder || 'A folder of slides, notes, code… (opened, not copied)'
                      : doc || 'A PDF, Markdown, code, text or picture file (opened, not copied)'}
                  </span>
                  <button
                    className="btn"
                    onClick={async () => {
                      const picked =
                        studyKind === 'folder'
                          ? await window.api.pickDirectory()
                          : await window.api.pickDocument()
                      if (!picked) return
                      if (studyKind === 'folder') setStudyFolder(picked)
                      else setDoc(picked)
                    }}
                  >
                    Choose…
                  </button>
                </div>
              </div>
            )}
            {mode !== 'work' && (
              <p className="field-hint">
                Its files go to ~/AI_Avatar/{MODE_NAME[mode]}/{name.trim() || '<name>'}, deleted
                with the session.
              </p>
            )}
          </div>
        )}

        {error && <p className="rewind-error new-page-error">{error}</p>}
        {tab === 'new' && (
          <footer className="plan-actions">
            <button className="btn" onClick={close} disabled={working}>
              Cancel
            </button>
            <span className="plan-spacer" />
            <button className="btn btn-primary" disabled={!valid} onClick={() => void create()}>
              Create · {MODE_NAME[mode]}
            </button>
          </footer>
        )}
      </div>
    </div>
  )
}
