import { activePage, useStore } from '../store/store'

const shortPath = (p: string): string => {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : p
}

/** Stage top-left: where you are (project) and where you can go (sessions, git, extensions, settings). */
export function NavBar(): React.JSX.Element {
  const page = useStore(activePage)
  const where = page?.doc ?? page?.cwd ?? ''
  const st = useStore.getState
  const open = useStore((s) => s.userTodos.filter((t) => !t.doneAt).length)

  return (
    <nav className="navbar" aria-label="Navigation">
      <button
        className="nav-primary"
        onClick={() => st().setSessionsOpen(true)}
        title="Sessions: open, rename or delete (Ctrl+O)"
      >
        Sessions
      </button>
      <button
        className="nav-project"
        onClick={() => st().setNewPageOpen(true)}
        title={`${where}\nOpen another session or create one (Ctrl+T)`}
      >
        <span className="label">
          {page?.mode === 'study' ? 'Document' : page?.mode === 'chat' ? 'Chat' : 'Project'}
        </span>
        <span className="nav-path">{where ? shortPath(where) : 'none'}</span>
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
        onClick={() => st().setTodosOpen(!st().todosOpen)}
        title="To-do list"
      >
        To-do{open > 0 ? ` ${open}` : ''}
      </button>
      <button
        className="nav-link"
        onClick={() => st().setTimersOpen(!st().timersOpen)}
        title="Reminders: ring in N minutes or at a time of day"
      >
        Timers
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
