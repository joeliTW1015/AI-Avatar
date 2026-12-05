import { useEffect, useState } from 'react'
import type { McpAddRequest, McpServerInfo, PluginInfo, SkillInfo } from '../../../shared/types'
import { useStore } from '../store/store'
import { HooksTab, MemoryTab } from './ConfigTabs'
import { CyberLifeLogo } from './CyberLifeLogo'
import { Decode } from './Decode'

type Tab = 'mcp' | 'skills' | 'plugins' | 'memory' | 'hooks'

const errText = (err: unknown): string =>
  String((err as Error)?.message ?? err).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

/** Split a command line into args, honouring simple quotes. */
function splitArgs(s: string): string[] {
  return (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((a) => a.replace(/^["']|["']$/g, ''))
}

function pairs(text: string, sep: RegExp): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const m = sep.exec(line)
    if (m) out[line.slice(0, m.index).trim()] = line.slice(m.index + m[0].length).trim()
  }
  return out
}

export function ExtensionsPanel(): React.JSX.Element | null {
  const open = useStore((s) => s.extensionsOpen)
  return open ? <ExtensionsDialog /> : null
}

function ExtensionsDialog(): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('mcp')
  const [dirty, setDirty] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = (): void => useStore.getState().setExtensionsOpen(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const apply = async (): Promise<void> => {
    setApplying(true)
    setError(null)
    try {
      await window.api.applyExtensions()
      setDirty(false)
    } catch (err) {
      setError(errText(err))
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="settings-backdrop" role="dialog" aria-modal="true" aria-label="Extensions">
      <div className="settings">
        <header className="settings-head">
          <div>
            <div className="label settings-eyebrow">
              <CyberLifeLogo variant="mark" className="eyebrow-mark" />
              <Decode text="Capabilities & config" />
            </div>
            <h1 className="settings-title">Extensions</h1>
          </div>
          <button className="settings-close" onClick={close}>
            <span className="label">Close · Esc</span>
          </button>
        </header>
        <nav className="settings-nav" aria-label="分類">
          {(
            [
              ['mcp', 'MCP', '外部工具伺服器'],
              ['skills', 'Skills', '技能'],
              ['plugins', 'Plugins', '外掛套件'],
              ['memory', 'Memory', 'AGENTS.md、CLAUDE.md 與記憶'],
              ['hooks', 'Hooks', '事件觸發的指令']
            ] as const
          ).map(([id, label, hint]) => (
            <button key={id} aria-current={tab === id} onClick={() => setTab(id)}>
              <span className="settings-nav-label">{label}</span>
              <span className="settings-nav-hint">{hint}</span>
            </button>
          ))}
        </nav>
        <div className="settings-body">
          {dirty && (
            <div className="notice notice-row">
              <span>
                變更會在重新載入對話後生效（對話內容會保留）；只重新載入目前的分頁，其他分頁下次啟動時套用。
              </span>
              <button className="btn btn-primary" disabled={applying} onClick={apply}>
                {applying ? '套用中…' : '立即套用'}
              </button>
            </div>
          )}
          {error && <p className="form-error">{error}</p>}
          {tab === 'mcp' && <McpTab onError={setError} />}
          {tab === 'skills' && <SkillsTab onDirty={() => setDirty(true)} onError={setError} />}
          {tab === 'plugins' && <PluginsTab onError={setError} />}
          {tab === 'memory' && <MemoryTab onDirty={() => setDirty(true)} onError={setError} />}
          {tab === 'hooks' && <HooksTab onDirty={() => setDirty(true)} onError={setError} />}
        </div>
      </div>
    </div>
  )
}

/* ---------------- MCP ---------------- */

function McpTab({ onError }: { onError: (e: string | null) => void }): React.JSX.Element {
  const [servers, setServers] = useState<McpServerInfo[] | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  const refresh = (): void => {
    void window.api.listMcp().then(setServers)
  }
  useEffect(refresh, [])

  const run = async (fn: () => Promise<void>): Promise<void> => {
    onError(null)
    try {
      await fn()
    } catch (err) {
      onError(errText(err))
    }
    refresh()
  }

  return (
    <div className="settings-section">
      <div className="settings-row">
        <p className="field-hint">Claude 目前連上的 MCP 伺服器。停用只影響這個 app 的對話。</p>
        <button className="btn" onClick={() => setAdding((a) => !a)}>
          {adding ? '取消' : '＋ 新增伺服器'}
        </button>
      </div>
      {adding && (
        <McpForm
          onDone={() => {
            setAdding(false)
            // The session restarts to pick the server up; give it a moment to connect.
            setTimeout(refresh, 2500)
          }}
          onError={onError}
        />
      )}
      {servers === null && <span className="label">Loading…</span>}
      {servers?.length === 0 && <p className="field-hint">沒有設定任何 MCP 伺服器。</p>}
      <ul className="ext-list">
        {servers?.map((s) => {
          const removable = ['user', 'project', 'local'].includes(s.scope ?? '')
          return (
            <li key={s.name} className="ext-item">
              <div className="ext-main">
                <span className="ext-dot" data-status={s.status} title={s.status} />
                <button
                  className="ext-name"
                  onClick={() => setExpanded(expanded === s.name ? null : s.name)}
                >
                  {s.name}
                </button>
                <span className="ext-meta">
                  {s.transport} · {s.scope ?? '—'} · {s.tools.length} tools · {s.status}
                </span>
                <div className="ext-actions">
                  {(s.status === 'failed' || s.status === 'needs-auth') && (
                    <button
                      className="btn btn-quiet"
                      onClick={() => run(() => window.api.reconnectMcp(s.name))}
                    >
                      重新連線
                    </button>
                  )}
                  <label className="toggle">
                    <input
                      type="checkbox"
                      checked={s.status !== 'disabled'}
                      onChange={(e) => run(() => window.api.toggleMcp(s.name, e.target.checked))}
                    />
                    <span className="toggle-track" aria-hidden="true" />
                  </label>
                  {removable && (
                    <button
                      className="btn btn-quiet"
                      data-danger={confirm === s.name ? '1' : '0'}
                      onBlur={() => setConfirm(null)}
                      onClick={() =>
                        confirm === s.name
                          ? run(() => window.api.removeMcp(s.name, s.scope))
                          : setConfirm(s.name)
                      }
                    >
                      {confirm === s.name ? '確定移除？' : '移除'}
                    </button>
                  )}
                </div>
              </div>
              {s.error && <p className="form-error">{s.error}</p>}
              {expanded === s.name && (
                <ul className="ext-tools">
                  {s.tools.map((t) => (
                    <li key={t.name}>
                      <code>{t.name}</code>
                      {t.description && <span> — {t.description}</span>}
                    </li>
                  ))}
                  {s.tools.length === 0 && <li className="field-hint">沒有工具</li>}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function McpForm({
  onDone,
  onError
}: {
  onDone: () => void
  onError: (e: string | null) => void
}): React.JSX.Element {
  const [f, setF] = useState({
    name: '',
    transport: 'stdio' as McpAddRequest['transport'],
    scope: 'user' as McpAddRequest['scope'],
    command: '',
    env: '',
    url: '',
    headers: ''
  })
  const [saving, setSaving] = useState(false)
  const up = (patch: Partial<typeof f>): void => setF({ ...f, ...patch })

  const submit = async (): Promise<void> => {
    onError(null)
    const parts = splitArgs(f.command)
    const req: McpAddRequest =
      f.transport === 'stdio'
        ? {
            name: f.name.trim(),
            scope: f.scope,
            transport: 'stdio',
            command: parts[0],
            args: parts.slice(1),
            env: pairs(f.env, /=/)
          }
        : {
            name: f.name.trim(),
            scope: f.scope,
            transport: f.transport,
            url: f.url.trim(),
            headers: pairs(f.headers, /:/)
          }
    setSaving(true)
    try {
      await window.api.addMcp(req)
      onDone()
    } catch (err) {
      onError(errText(err))
    } finally {
      setSaving(false)
    }
  }

  const valid = f.name.trim() && (f.transport === 'stdio' ? f.command.trim() : f.url.trim())
  return (
    <div className="ext-form">
      <div className="settings-grid">
        <label className="field">
          <span className="field-label">名稱</span>
          <input
            value={f.name}
            placeholder="例如 github"
            onChange={(e) => up({ name: e.target.value })}
          />
        </label>
        <label className="field">
          <span className="field-label">類型</span>
          <select
            value={f.transport}
            onChange={(e) => up({ transport: e.target.value as McpAddRequest['transport'] })}
          >
            <option value="stdio">stdio（本機指令）</option>
            <option value="http">HTTP</option>
            <option value="sse">SSE</option>
          </select>
        </label>
        <label className="field">
          <span className="field-label">範圍</span>
          <select
            value={f.scope}
            onChange={(e) => up({ scope: e.target.value as McpAddRequest['scope'] })}
          >
            <option value="user">User（所有專案）</option>
            <option value="project">Project（.mcp.json，會進版控）</option>
            <option value="local">Local（只有這個專案、不進版控）</option>
          </select>
        </label>
      </div>
      {f.transport === 'stdio' ? (
        <>
          <label className="field">
            <span className="field-label">指令</span>
            <input
              className="mono-input"
              value={f.command}
              placeholder="npx -y @modelcontextprotocol/server-filesystem ~/Documents"
              onChange={(e) => up({ command: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">環境變數（每行 KEY=VALUE）</span>
            <textarea
              className="mono"
              rows={2}
              value={f.env}
              onChange={(e) => up({ env: e.target.value })}
            />
          </label>
        </>
      ) : (
        <>
          <label className="field">
            <span className="field-label">URL</span>
            <input
              className="mono-input"
              value={f.url}
              placeholder="https://…/mcp"
              onChange={(e) => up({ url: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Headers（每行 Name: value）</span>
            <textarea
              className="mono"
              rows={2}
              value={f.headers}
              onChange={(e) => up({ headers: e.target.value })}
            />
          </label>
        </>
      )}
      <button className="btn btn-primary" disabled={!valid || saving} onClick={submit}>
        {saving ? '新增中…' : '新增並重新載入'}
      </button>
    </div>
  )
}

/* ---------------- Skills ---------------- */

function SkillsTab({
  onDirty,
  onError
}: {
  onDirty: () => void
  onError: (e: string | null) => void
}): React.JSX.Element {
  const [skills, setSkills] = useState<SkillInfo[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const disabled = useStore((s) => s.settings?.extensions.disabledSkills)

  const refresh = (): void => {
    void window.api.listSkills().then(setSkills)
  }
  useEffect(refresh, [disabled])

  const toggle = async (id: string, on: boolean): Promise<void> => {
    const cur = useStore.getState().settings?.extensions.disabledSkills ?? []
    const next = on ? cur.filter((x) => x !== id) : [...new Set([...cur, id])]
    await window.api.updateSettings({ extensions: { disabledSkills: next } })
    onDirty()
  }

  const create = async (): Promise<void> => {
    onError(null)
    try {
      const dir = await window.api.createSkill(name, desc)
      setCreating(false)
      setName('')
      setDesc('')
      refresh()
      onDirty()
      void window.api.openPath(`${dir}/SKILL.md`)
    } catch (err) {
      onError(errText(err))
    }
  }

  const groups: [SkillInfo['source'], string][] = [
    ['user', 'User'],
    ['project', 'Project'],
    ['plugin', 'From plugins']
  ]
  return (
    <div className="settings-section">
      <div className="settings-row">
        <p className="field-hint">關閉的 skill 不會出現在 Claude 可用的清單與 / 指令中。</p>
        <button className="btn" onClick={() => setCreating((c) => !c)}>
          {creating ? '取消' : '＋ 新增 skill'}
        </button>
      </div>
      {creating && (
        <div className="ext-form">
          <label className="field">
            <span className="field-label">名稱（英數字，會成為資料夾名稱）</span>
            <input
              value={name}
              placeholder="release-notes"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">說明（Claude 依這段判斷何時使用）</span>
            <textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />
          </label>
          <button
            className="btn btn-primary"
            disabled={!name.trim() || !desc.trim()}
            onClick={create}
          >
            建立並開啟 SKILL.md
          </button>
        </div>
      )}
      {skills === null && <span className="label">Loading…</span>}
      {groups.map(([src, label]) => {
        const list = skills?.filter((s) => s.source === src) ?? []
        if (!list.length) return null
        return (
          <div key={src}>
            <h2 className="settings-h2">
              {label} · {list.length}
            </h2>
            <ul className="ext-list">
              {list.map((s) => (
                <li key={s.id} className="ext-item" data-off={s.enabled ? '0' : '1'}>
                  <div className="ext-main">
                    <label className="toggle">
                      <input
                        type="checkbox"
                        checked={s.enabled}
                        onChange={(e) => toggle(s.id, e.target.checked)}
                      />
                      <span className="toggle-track" aria-hidden="true" />
                    </label>
                    <span className="ext-name-static">{s.id}</span>
                    <div className="ext-actions">
                      <button className="btn btn-quiet" onClick={() => window.api.openPath(s.path)}>
                        開啟資料夾
                      </button>
                    </div>
                  </div>
                  {s.description && <p className="ext-desc">{s.description}</p>}
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}

/* ---------------- Plugins ---------------- */

function PluginsTab({ onError }: { onError: (e: string | null) => void }): React.JSX.Element {
  const [plugins, setPlugins] = useState<PluginInfo[] | null>(null)
  const refresh = (): void => {
    void window.api.listPlugins().then(setPlugins)
  }
  useEffect(refresh, [])
  const toggle = async (id: string, on: boolean): Promise<void> => {
    onError(null)
    try {
      await window.api.setPluginEnabled(id, on)
    } catch (err) {
      onError(errText(err))
    }
    refresh()
  }
  return (
    <div className="settings-section">
      <p className="field-hint">外掛會帶入 skills、指令、agents 與 hooks。切換後立即重新載入。</p>
      {plugins?.length === 0 && <p className="field-hint">沒有安裝任何外掛。</p>}
      <ul className="ext-list">
        {plugins?.map((p) => (
          <li key={p.id} className="ext-item" data-off={p.enabled ? '0' : '1'}>
            <div className="ext-main">
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={p.enabled}
                  onChange={(e) => toggle(p.id, e.target.checked)}
                />
                <span className="toggle-track" aria-hidden="true" />
              </label>
              <span className="ext-name-static">{p.name}</span>
              <span className="ext-meta">
                {p.id} · v{p.version}
              </span>
              <div className="ext-actions">
                <button className="btn btn-quiet" onClick={() => window.api.openPath(p.path)}>
                  開啟資料夾
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
