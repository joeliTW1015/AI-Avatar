import { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ConfigScope, HookEntry, MemoryFile } from '../../../shared/types'
import { LINKS, keepFileLinks } from './mdLinks'

const errText = (err: unknown): string =>
  String((err as Error)?.message ?? err).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

const SCOPE_LABEL: Record<MemoryFile['scope'], string> = {
  user: 'User',
  project: 'Project',
  local: 'Local',
  auto: 'Auto memory'
}

interface TabProps {
  onDirty: () => void
  onError: (e: string | null) => void
}

/* ---------------- Memory (CLAUDE.md + auto memory) ---------------- */

export function MemoryTab({ onDirty, onError }: TabProps): React.JSX.Element {
  const [files, setFiles] = useState<MemoryFile[] | null>(null)
  const [path, setPath] = useState<string | null>(null)
  const [saved, setSaved] = useState('')
  const [text, setText] = useState('')
  const [editing, setEditing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [newName, setNewName] = useState<string | null>(null)
  const dirty = text !== saved
  const current = files?.find((f) => f.path === path)

  const load = async (p: string, list: MemoryFile[] | null): Promise<void> => {
    const f = list?.find((x) => x.path === p)
    const body = await window.api.readMemory(p)
    setPath(p)
    setSaved(body)
    setText(body)
    setEditing(!f?.exists || !body)
    setConfirmDelete(false)
  }

  const open = (p: string): void => {
    if (dirty && !window.confirm('目前的檔案還沒儲存，要放棄變更嗎？')) return
    void load(p, files)
  }

  /** Reload the file list; open `select` when it isn't the current file. */
  const refresh = async (select?: string): Promise<void> => {
    const list = await window.api.listMemory()
    setFiles(list)
    if (select && select !== path) await load(select, list)
  }

  // First visit: list the files and open the first one that exists.
  useEffect(() => {
    let live = true
    void (async () => {
      const list = await window.api.listMemory()
      const first = list.find((f) => f.exists)
      const body = first ? await window.api.readMemory(first.path) : ''
      if (!live) return
      setFiles(list)
      if (first) {
        setPath(first.path)
        setSaved(body)
        setText(body)
        setEditing(!body)
      }
    })()
    return () => {
      live = false
    }
  }, [])

  const save = async (): Promise<void> => {
    if (!path) return
    onError(null)
    try {
      await window.api.writeMemory(path, text)
      setSaved(text)
      onDirty()
      void refresh(path ?? undefined)
    } catch (err) {
      onError(errText(err))
    }
  }

  const remove = async (): Promise<void> => {
    if (!path) return
    if (!confirmDelete) return setConfirmDelete(true)
    try {
      await window.api.deleteMemory(path)
      setPath(null)
      setSaved('')
      setText('')
      onDirty()
      void refresh()
    } catch (err) {
      onError(errText(err))
    }
  }

  const createAuto = async (): Promise<void> => {
    const name = (newName ?? '').trim().replace(/\.md$/, '')
    // MEMORY.md is always listed, so its folder is the auto-memory folder.
    const dir = files?.find((f) => f.scope === 'auto')?.path.replace(/[^/\\]+$/, '')
    if (!dir) return
    if (!name || !/^[\w.-]+$/.test(name)) return onError('檔名只能用英數字、-、_、.')
    onError(null)
    setNewName(null)
    const p = `${dir}${name}.md`
    await window.api.writeMemory(
      p,
      `---\nname: ${name}\ndescription: \nmetadata:\n  type: project\n---\n\n`
    )
    await refresh(p)
    onDirty()
  }

  const groups = (['user', 'project', 'local', 'auto'] as const).map(
    (s) => [s, files?.filter((f) => f.scope === s) ?? []] as const
  )

  return (
    <div className="mem">
      <aside className="mem-list">
        {files === null && <span className="label">Loading…</span>}
        {groups.map(([scope, list]) =>
          list.length || scope === 'auto' ? (
            <div key={scope}>
              <div className="label mem-group">{SCOPE_LABEL[scope]}</div>
              {list.map((f) => (
                <button
                  key={f.path}
                  className="mem-file"
                  aria-current={f.path === path}
                  data-missing={f.exists ? '0' : '1'}
                  onClick={() => open(f.path)}
                  title={f.path}
                >
                  {f.label}
                  {!f.exists && <span className="mem-new">＋ 建立</span>}
                </button>
              ))}
              {scope === 'auto' &&
                (newName === null ? (
                  <button className="btn-quiet mem-add" onClick={() => setNewName('')}>
                    ＋ 新 memory 檔
                  </button>
                ) : (
                  <div className="mem-add-form">
                    <input
                      autoFocus
                      value={newName}
                      placeholder="檔名"
                      onChange={(e) => setNewName(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && void createAuto()}
                    />
                    <button className="btn" onClick={() => void createAuto()}>
                      建立
                    </button>
                  </div>
                ))}
            </div>
          ) : null
        )}
      </aside>
      <section className="mem-editor">
        {current ? (
          <>
            <div className="mem-head">
              <span className="mem-path" title={current.path}>
                {current.path}
              </span>
              {dirty && <span className="label mem-dirty">Unsaved</span>}
              <div className="modes" role="group" aria-label="模式">
                <button aria-pressed={!editing} onClick={() => setEditing(false)}>
                  預覽
                </button>
                <button aria-pressed={editing} onClick={() => setEditing(true)}>
                  編輯
                </button>
              </div>
            </div>
            {editing ? (
              <textarea
                className="mono mem-text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault()
                    void save()
                  }
                }}
                placeholder="（空白檔案）"
              />
            ) : (
              <div className="mem-preview entry-text">
                {text ? (
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    urlTransform={keepFileLinks}
                    components={LINKS}
                  >
                    {text}
                  </ReactMarkdown>
                ) : (
                  <span className="field-hint">（空白檔案）</span>
                )}
              </div>
            )}
            <div className="mem-actions">
              <button className="btn btn-primary" disabled={!dirty} onClick={() => void save()}>
                儲存 · Ctrl+S
              </button>
              {dirty && (
                <button className="btn" onClick={() => setText(saved)}>
                  還原
                </button>
              )}
              <span className="plan-spacer" />
              {current.scope === 'auto' && (
                <button className="btn" data-danger="1" onClick={() => void remove()}>
                  {confirmDelete ? '再按一次刪除' : '刪除'}
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="drawer-empty">選擇左邊的檔案。</div>
        )}
      </section>
    </div>
  )
}

/* ---------------- Hooks ---------------- */

const EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'UserPromptSubmit',
  'Notification',
  'Stop',
  'SubagentStop',
  'SessionStart',
  'SessionEnd',
  'PreCompact'
]
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse'])
const SCOPES: ConfigScope[] = ['user', 'project', 'local']

type Draft = Omit<HookEntry, 'id'>
const EMPTY: Draft = {
  scope: 'local',
  event: 'PostToolUse',
  matcher: '',
  type: 'command',
  command: '',
  timeout: undefined
}

export function HooksTab({ onDirty, onError }: TabProps): React.JSX.Element {
  const [hooks, setHooks] = useState<HookEntry[] | null>(null)
  const [files, setFiles] = useState<Record<ConfigScope, string> | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [editId, setEditId] = useState<string | undefined>()
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const refresh = (): void => {
    void window.api.listHooks().then((r) => {
      setHooks(r.hooks)
      setFiles(r.files)
    })
  }
  useEffect(refresh, [])

  const save = async (): Promise<void> => {
    if (!draft) return
    onError(null)
    try {
      setHooks(await window.api.saveHook(draft, editId))
      setDraft(null)
      setEditId(undefined)
      onDirty()
    } catch (err) {
      onError(errText(err))
    }
  }

  const remove = async (id: string): Promise<void> => {
    if (confirmId !== id) return setConfirmId(id)
    onError(null)
    try {
      setHooks(await window.api.deleteHook(id))
      setConfirmId(null)
      onDirty()
    } catch (err) {
      onError(errText(err))
    }
  }

  const byEvent = new Map<string, HookEntry[]>()
  for (const h of hooks ?? []) byEvent.set(h.event, [...(byEvent.get(h.event) ?? []), h])

  return (
    <div className="settings-section">
      <div className="settings-row">
        <p className="field-hint">
          Hooks 在 Claude Code 的事件發生時執行 shell 指令。只會修改設定檔的 hooks
          區段，寫入前會備份成 .bak。
        </p>
        <button
          className="btn"
          onClick={() => {
            setDraft(draft ? null : EMPTY)
            setEditId(undefined)
          }}
        >
          {draft && !editId ? '取消' : '＋ 新增 hook'}
        </button>
      </div>

      {draft && (
        <div className="ext-form">
          <div className="settings-grid">
            <label className="field">
              <span className="field-label">事件</span>
              <select
                value={draft.event}
                onChange={(e) => setDraft({ ...draft, event: e.target.value })}
              >
                {EVENTS.map((ev) => (
                  <option key={ev}>{ev}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Scope</span>
              <select
                value={draft.scope}
                onChange={(e) => setDraft({ ...draft, scope: e.target.value as ConfigScope })}
              >
                {SCOPES.map((s) => (
                  <option key={s} value={s}>
                    {s} · {files?.[s]}
                  </option>
                ))}
              </select>
            </label>
            {TOOL_EVENTS.has(draft.event) && (
              <label className="field">
                <span className="field-label">
                  Matcher（工具名稱，可用 | 或 regex；空白＝全部）
                </span>
                <input
                  className="mono"
                  value={draft.matcher}
                  placeholder="Edit|Write"
                  onChange={(e) => setDraft({ ...draft, matcher: e.target.value })}
                />
              </label>
            )}
            <label className="field">
              <span className="field-label">Timeout（秒，選填）</span>
              <input
                type="number"
                min={1}
                value={draft.timeout ?? ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    timeout: e.target.value ? Number(e.target.value) : undefined
                  })
                }
              />
            </label>
          </div>
          <label className="field">
            <span className="field-label">指令</span>
            <textarea
              className="mono"
              rows={3}
              value={draft.command}
              placeholder='npx prettier --write "$CLAUDE_PROJECT_DIR"'
              onChange={(e) => setDraft({ ...draft, command: e.target.value })}
            />
          </label>
          <div className="settings-actions">
            <button
              className="btn btn-primary"
              disabled={!draft.command.trim()}
              onClick={() => void save()}
            >
              {editId ? '儲存變更' : '新增'}
            </button>
            {editId && (
              <button
                className="btn"
                onClick={() => {
                  setDraft(null)
                  setEditId(undefined)
                }}
              >
                取消
              </button>
            )}
          </div>
        </div>
      )}

      {hooks === null && <span className="label">Loading…</span>}
      {hooks?.length === 0 && <div className="drawer-empty">目前沒有任何 hook。</div>}
      {[...byEvent].map(([event, list]) => (
        <div key={event}>
          <h2 className="settings-h2">
            {event} · {list.length}
          </h2>
          <ul className="ext-list">
            {list.map((h) => (
              <li key={h.id} className="ext-item">
                <div className="ext-main">
                  <span className="badge">{h.scope}</span>
                  {h.matcher && <span className="hook-matcher">{h.matcher}</span>}
                  <div className="ext-actions">
                    <button
                      className="btn btn-quiet"
                      disabled={h.type !== 'command'}
                      title={
                        h.type !== 'command' ? '只能在這裡編輯 command 類型的 hook' : undefined
                      }
                      onClick={() => {
                        setDraft({
                          scope: h.scope,
                          event: h.event,
                          matcher: h.matcher,
                          type: h.type,
                          command: h.command,
                          timeout: h.timeout
                        })
                        setEditId(h.id)
                      }}
                    >
                      編輯
                    </button>
                    <button className="btn" data-danger="1" onClick={() => void remove(h.id)}>
                      {confirmId === h.id ? '再按一次刪除' : '刪除'}
                    </button>
                  </div>
                </div>
                <pre className="hook-command">
                  {h.type !== 'command' ? `[${h.type}] ` : ''}
                  {h.command}
                  {h.timeout ? `  · ${h.timeout}s` : ''}
                </pre>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
