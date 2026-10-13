import { useEffect, useRef, useState } from 'react'
import { activePage, useStore } from '../store/store'
import { canAdjustScene } from '../stage/scenes'

const shortPath = (p: string): string => {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : p
}

/** The rarely used destinations, folded under the "⋯" button. */
function MoreMenu(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const st = useStore.getState
  const scene = useStore((s) => s.settings?.ui.scene ?? 'window-light')
  const stage3d = useStore((s) => s.settings?.ui.stage3d ?? true)
  const current = useStore((s) => s.settings?.character ?? 'chloe')
  const [characters, setCharacters] = useState<{ id: string; name: string }[]>([])

  // The characters to switch to, fresh each time the menu opens
  useEffect(() => {
    if (open) void window.api.listCharacters().then(setCharacters)
  }, [open])

  // Esc and clicks outside close it (Esc never reaches the app's interrupt shortcut).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    const onDown = (e: PointerEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onDown, true)
    }
  }, [open])

  const go = (fn: () => void) => (): void => {
    setOpen(false)
    fn()
  }

  return (
    <div className="nav-more" ref={box}>
      <button
        className="nav-link nav-dots"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More"
        title="Briefing, Git, Extensions, Usage, character"
        onClick={() => setOpen((o) => !o)}
      >
        ⋯
      </button>
      {open && (
        <div className="nav-menu" role="menu">
          <button
            role="menuitem"
            onClick={go(() => {
              st().pushToast({ label: 'BRIEFING', detail: 'Gathering…', tone: 'info' })
              void window.api.runBriefing()
            })}
          >
            Daily briefing
          </button>
          <button role="menuitem" onClick={go(() => st().setGitOpen(true))}>
            Git<kbd>Ctrl+G</kbd>
          </button>
          <button role="menuitem" onClick={go(() => st().setExtensionsOpen(true))}>
            Extensions<kbd>Ctrl+E</kbd>
          </button>
          <button role="menuitem" onClick={go(() => st().setUsageOpen(true))}>
            Usage<kbd>Ctrl+U</kbd>
          </button>
          <button
            role="menuitem"
            disabled={!stage3d || !canAdjustScene(scene)}
            title="Where she stands in the background, which way she faces"
            onClick={go(() => st().setSceneAdjust(scene))}
          >
            Adjust background
          </button>
          {characters.length > 1 && (
            <>
              <div className="nav-menu-head">Character</div>
              {characters.map((c) => (
                <button
                  key={c.id}
                  role="menuitemradio"
                  aria-checked={c.id === current}
                  disabled={c.id === current}
                  className={c.id === current ? 'nav-menu-current' : undefined}
                  onClick={go(() => void window.api.updateSettings({ character: c.id }))}
                >
                  {c.name}
                  {c.id === current && <kbd>active</kbd>}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Stage top-left: where you are (project) and where you can go (sessions, timers, pet, settings). */
export function NavBar(): React.JSX.Element {
  const page = useStore(activePage)
  const where = page?.doc ?? page?.folder ?? page?.cwd ?? ''
  const st = useStore.getState
  const stage3d = useStore((s) => s.settings?.ui.stage3d ?? true)
  const muted = useStore((s) => s.settings?.ui.muteAll ?? false)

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
          {page?.mode === 'study'
            ? page.folder
              ? 'Folder'
              : 'Document'
            : page?.mode === 'chat'
              ? 'Chat'
              : 'Project'}
        </span>
        <span className="nav-path">{where ? shortPath(where) : 'none'}</span>
      </button>
      <span className="nav-sep" aria-hidden="true" />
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
        className="nav-link nav-stage"
        aria-pressed={stage3d}
        onClick={() => void window.api.updateSettings({ ui: { stage3d: !stage3d } })}
        title={
          stage3d
            ? 'Turn the 3D stage off: plain grey stage, no rendering'
            : 'Turn the 3D stage back on'
        }
      >
        3D
        <span className="nav-stage-dot" data-on={stage3d ? '1' : '0'} aria-hidden="true" />
      </button>
      <button
        className="nav-link nav-mute"
        aria-pressed={muted}
        aria-label={muted ? 'Unmute' : 'Mute all sound'}
        title={
          muted
            ? 'Muted: voice, music and interface sounds are off. Click to restore (the reminder alarm still rings)'
            : 'Mute her voice, the music and interface sounds'
        }
        onClick={() => void window.api.updateSettings({ ui: { muteAll: !muted } })}
      >
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
          <path fill="currentColor" d="M2 6h2.6L8 3v10L4.6 10H2z" />
          {muted ? (
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              d="M10.5 6l3.5 4M14 6l-3.5 4"
            />
          ) : (
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              d="M10.5 6.2a2.6 2.6 0 0 1 0 3.6M12.3 4.5a5 5 0 0 1 0 7"
            />
          )}
        </svg>
      </button>
      <button
        className="nav-link nav-gear"
        onClick={() => st().setSettingsOpen(true)}
        aria-label="Settings"
        title="Settings (Ctrl+,)"
      >
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M6.9 1h2.2l.4 1.9c.4.1.8.3 1.1.5l1.7-.9 1.5 1.5-.9 1.7c.2.3.4.7.5 1.1l1.9.4v2.2l-1.9.4c-.1.4-.3.8-.5 1.1l.9 1.7-1.5 1.5-1.7-.9c-.3.2-.7.4-1.1.5L9.1 15H6.9l-.4-1.9c-.4-.1-.8-.3-1.1-.5l-1.7.9-1.5-1.5.9-1.7c-.2-.3-.4-.7-.5-1.1L1 9.1V6.9l1.9-.4c.1-.4.3-.8.5-1.1l-.9-1.7 1.5-1.5 1.7.9c.3-.2.7-.4 1.1-.5zM8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z"
          />
        </svg>
      </button>
      <MoreMenu />
    </nav>
  )
}
