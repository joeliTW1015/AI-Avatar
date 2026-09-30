import { restartSession, useStore } from '../store/store'

const shortPath = (p: string): string => {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : p
}

/** Stage top-left: where you are (project) and where you can go (sessions, git, extensions, settings). */
export function NavBar(): React.JSX.Element {
  const cwd = useStore((s) => s.cwd)
  const busy = useStore((s) => s.busy)
  const st = useStore.getState

  const pickProject = async (): Promise<void> => {
    const dir = await window.api.pickDirectory()
    if (dir) await restartSession(dir)
  }

  return (
    <nav className="navbar" aria-label="導覽">
      <button
        className="nav-primary"
        onClick={() => st().setSessionsOpen(true)}
        title="對話與專案（Ctrl+O）"
      >
        Sessions
      </button>
      <button
        className="nav-project"
        onClick={pickProject}
        disabled={busy}
        title={`${cwd}\n點擊切換專案資料夾（開始新對話）`}
      >
        <span className="label">Project</span>
        <span className="nav-path">{cwd ? shortPath(cwd) : '未選擇'}</span>
      </button>
      <span className="nav-sep" aria-hidden="true" />
      <button className="nav-link" onClick={() => st().setGitOpen(true)} title="Git（Ctrl+G）">
        Git
      </button>
      <button
        className="nav-link"
        onClick={() => st().setExtensionsOpen(true)}
        title="MCP、Skills、Plugins（Ctrl+E）"
      >
        Extensions
      </button>
      <button
        className="nav-link"
        onClick={() => st().setSettingsOpen(true)}
        title="設定（Ctrl+,）"
      >
        Settings
      </button>
    </nav>
  )
}
