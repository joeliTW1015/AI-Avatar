import { useEffect, useState } from 'react'
import type { GitFile, GitStatus } from '../../../shared/types'
import { useStore } from '../store/store'
import { CyberLifeLogo } from './CyberLifeLogo'
import { Decode } from './Decode'

const isStaged = (f: GitFile): boolean => !f.untracked && f.index !== '.'
const letter = (f: GitFile): string =>
  f.untracked ? 'U' : (f.index !== '.' ? f.index : f.worktree).replace('?', 'U')

export function GitPanel(): React.JSX.Element | null {
  const open = useStore((s) => s.gitOpen)
  return open ? <GitDrawer /> : null
}

function GitDrawer(): React.JSX.Element {
  const [st, setSt] = useState<GitStatus | null>(null)
  const [message, setMessage] = useState('')
  const [push, setPush] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [output, setOutput] = useState<{ ok: boolean; text: string } | null>(null)
  const claudeBusy = useStore((s) => s.busy)
  const close = (): void => useStore.getState().setGitOpen(false)

  const refresh = (): void => {
    void window.api.gitStatus().then(setSt)
  }
  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 5000)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      clearInterval(t)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [])

  /** Run a git action with a busy label; show its output or error in the panel. */
  const act = async (label: string, fn: () => Promise<string | void>): Promise<void> => {
    setBusy(label)
    setOutput(null)
    try {
      const out = await fn()
      if (out) setOutput({ ok: true, text: out })
    } catch (err) {
      setOutput({
        ok: false,
        text: String((err as Error).message ?? err).replace(
          /^Error invoking remote method '[^']+': (Error: )?/,
          ''
        )
      })
    } finally {
      setBusy(null)
      refresh()
    }
  }

  const generate = (): Promise<void> =>
    act('Writing message…', async () => {
      setMessage(await window.api.gitGenerateMessage())
    })
  const commit = (): Promise<void> =>
    act(push ? 'Committing & pushing…' : 'Committing…', async () => {
      const out = await window.api.gitCommitPush(message, push)
      setMessage('')
      useStore
        .getState()
        .pushToast({ label: push ? 'PUSHED' : 'COMMITTED', detail: st?.branch, tone: 'ok' })
      return out || (push ? 'Committed and pushed' : 'Committed')
    })

  const staged = st?.files.filter(isStaged) ?? []
  const unstaged =
    st?.files.filter((f) => !isStaged(f) || (f.worktree !== '.' && !f.untracked)) ?? []

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Git">
        <header className="drawer-head">
          <div>
            <div className="label settings-eyebrow">
              <CyberLifeLogo variant="mark" className="eyebrow-mark" />
              <Decode text="Version control" />
            </div>
            <h1 className="settings-title">Git</h1>
          </div>
          <button className="settings-close" onClick={close}>
            <span className="label">Close · Esc</span>
          </button>
        </header>

        {!st && (
          <div className="drawer-body">
            <div className="label drawer-empty">Loading…</div>
          </div>
        )}
        {st && !st.isRepo && !st.cwd && (
          <div className="drawer-body">
            <p className="drawer-empty">Open a work page to see its project here.</p>
          </div>
        )}
        {st && !st.isRepo && st.cwd && (
          <div className="drawer-body">
            <p className="drawer-empty">{st.cwd} is not a git repository yet.</p>
            <button
              className="btn btn-primary"
              onClick={() => act('Initializing…', () => window.api.gitInit())}
            >
              Initialize git
            </button>
          </div>
        )}
        {st?.isRepo && (
          <>
            <div className="git-head">
              <label className="git-branch">
                <span className="label">Branch</span>
                <select
                  value={st.branch}
                  disabled={!!busy || claudeBusy}
                  onChange={(e) => act('Switching…', () => window.api.gitCheckout(e.target.value))}
                >
                  <optgroup label="Local">
                    {(st.branch && !st.branches.includes(st.branch)
                      ? [st.branch, ...st.branches]
                      : st.branches
                    ).map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </optgroup>
                  {st.remoteBranches.length > 0 && (
                    <optgroup label="Remote">
                      {st.remoteBranches.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
              <div className="git-sync">
                <span className="git-upstream" title={st.upstream ?? 'No upstream'}>
                  {st.upstream ?? 'no upstream'}
                </span>
                <span className="git-ab" title="Ahead / behind">
                  ↑{st.ahead} ↓{st.behind}
                </span>
                <button
                  className="btn btn-quiet"
                  disabled={!!busy}
                  onClick={() => act('Fetching…', () => window.api.gitFetch())}
                >
                  Fetch
                </button>
                <button
                  className="btn btn-quiet"
                  disabled={!!busy}
                  onClick={() => act('Pulling…', () => window.api.gitPull())}
                >
                  Pull
                </button>
              </div>
            </div>

            <div className="drawer-body git-body">
              <section className="git-section">
                <div className="git-section-head">
                  <span className="label">Changes · {st.files.length}</span>
                  {st.files.length > 0 && (
                    <div>
                      <button
                        className="btn btn-quiet"
                        onClick={() =>
                          act('Staging…', () => window.api.gitStage(st.files.map((f) => f.path)))
                        }
                      >
                        Stage all
                      </button>
                      <button
                        className="btn btn-quiet"
                        disabled={!staged.length}
                        onClick={() =>
                          act('Unstaging…', () => window.api.gitUnstage(staged.map((f) => f.path)))
                        }
                      >
                        Unstage all
                      </button>
                    </div>
                  )}
                </div>
                {st.files.length === 0 && <p className="field-hint">Working tree clean.</p>}
                <ul className="git-files">
                  {st.files.map((f) => (
                    <li key={f.path} className="git-file" data-staged={isStaged(f) ? '1' : '0'}>
                      <input
                        type="checkbox"
                        checked={isStaged(f)}
                        title={isStaged(f) ? 'Unstage' : 'Stage'}
                        onChange={(e) =>
                          act('…', () =>
                            e.target.checked
                              ? window.api.gitStage([f.path])
                              : window.api.gitUnstage([f.path])
                          )
                        }
                      />
                      <span className="git-letter" data-l={letter(f)}>
                        {letter(f)}
                      </span>
                      <span className="git-path" title={f.path}>
                        {f.path}
                      </span>
                      {(f.added !== undefined || f.removed !== undefined) && (
                        <span className="git-lines">
                          <span className="git-add">+{f.added ?? 0}</span>
                          <span className="git-del">−{f.removed ?? 0}</span>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                {unstaged.length > 0 && staged.length > 0 && (
                  <p className="field-hint">Only checked (staged) files are committed.</p>
                )}
              </section>

              <section className="git-section">
                <div className="git-section-head">
                  <span className="label">Commit</span>
                  <button
                    className="btn"
                    disabled={!!busy || st.files.length === 0}
                    onClick={generate}
                  >
                    ✦ Generate message
                  </button>
                </div>
                <textarea
                  className="git-message"
                  rows={5}
                  value={message}
                  placeholder="Generate a message from the changes, or write your own"
                  onChange={(e) => setMessage(e.target.value)}
                />
                <div className="git-actions">
                  <label className="toggle">
                    <input
                      type="checkbox"
                      checked={push}
                      onChange={(e) => setPush(e.target.checked)}
                    />
                    <span className="toggle-track" aria-hidden="true" />
                    <span>Push after commit</span>
                  </label>
                  <button
                    className="btn btn-primary"
                    disabled={
                      !!busy || !message.trim() || (staged.length === 0 && st.files.length === 0)
                    }
                    onClick={commit}
                  >
                    {push ? 'Commit & Push' : 'Commit'}
                  </button>
                </div>
                {busy && <p className="label git-busy">{busy}</p>}
                {output && (
                  <pre className="git-output" data-ok={output.ok ? '1' : '0'}>
                    {output.text}
                  </pre>
                )}
              </section>

              <section className="git-section">
                <span className="label">History</span>
                <ul className="git-log">
                  {st.log.map((c) => (
                    <li key={c.hash}>
                      <span className="git-hash">{c.hash}</span>
                      <span className="git-subject" title={c.subject}>
                        {c.subject}
                      </span>
                      <span className="git-when">{c.date}</span>
                    </li>
                  ))}
                  {st.log.length === 0 && <li className="git-empty field-hint">No commits yet</li>}
                </ul>
              </section>
            </div>
          </>
        )}
      </aside>
    </div>
  )
}
