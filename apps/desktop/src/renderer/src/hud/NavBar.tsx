import { restartSession, sessionBusy, useStore } from '../store/store'

const shortPath = (p: string): string => {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : p
}

/** Stage top-left: where you are (project) and where you can go (sessions, git, extensions, settings). */
export function NavBar(): React.JSX.Element {
  const cwd = useStore((s) => s.cwd)
  const busy = useStore((s) => sessionBusy(s, 'work'))
  const st = useStore.getState

  const pickProject = async (): Promise<void> => {
    const dir = await window.api.pickDirectory()
    if (dir) await restartSession(dir)
  }

  return (
    <nav className="navbar" aria-label="Navigation">
      <button
        className="nav-primary"
        onClick={() => st().setSessionsOpen(true)}
        title="Sessions and projects (Ctrl+O)"
      >
        Sessions
      </button>
      <button
        className="nav-project"
        onClick={pickProject}
        disabled={busy}
        title={`${cwd}\nClick to switch project folder (starts a new session)`}
      >
        <span className="label">Project</span>
        <span className="nav-path">{cwd ? shortPath(cwd) : 'none'}</span>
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
        onClick={() => st().setUsageOpen(true)}
        title="Usage history (Ctrl+U)"
      >
        Usage
      </button>
      <button
        className="nav-link"
        onClick={() => void window.api.togglePet(true)}
        title="Pet mode: just the avatar in a small window (Ctrl+P)"
      >
        Pet
      </button>
      <button
        className="nav-link"
        onClick={() => st().setSettingsOpen(true)}
        title="Settings (Ctrl+,)"
      >
        Settings
      </button>
    </nav>
  )
}
