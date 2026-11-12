import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import { findProgram as find } from './claude/cliPath'

/** Terminal emulators and how each runs a command in a folder */
const TERMINALS: [string, (cwd: string, cmd: string[]) => string[]][] = [
  ['cosmic-term', (cwd, cmd) => ['-w', cwd, '--', ...cmd]],
  ['gnome-terminal', (cwd, cmd) => [`--working-directory=${cwd}`, '--', ...cmd]],
  ['ptyxis', (cwd, cmd) => ['--new-window', '--working-directory', cwd, '--', ...cmd]],
  ['konsole', (cwd, cmd) => ['--workdir', cwd, '-e', ...cmd]],
  ['kitty', (cwd, cmd) => ['--directory', cwd, ...cmd]],
  ['alacritty', (cwd, cmd) => ['--working-directory', cwd, '-e', ...cmd]],
  ['wezterm', (cwd, cmd) => ['start', '--cwd', cwd, '--', ...cmd]],
  ['xfce4-terminal', (cwd, cmd) => ['--working-directory', cwd, '-x', ...cmd]],
  ['x-terminal-emulator', (_cwd, cmd) => ['-e', ...cmd]],
  ['xterm', (_cwd, cmd) => ['-e', ...cmd]]
]

/** The environment without what the AppImage runtime adds (it would leak into the terminal) */
export function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  const appDir = env.APPDIR
  for (const k of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD', 'ELECTRON_RUN_AS_NODE']) delete env[k]
  if (appDir && env.LD_LIBRARY_PATH?.includes(appDir)) delete env.LD_LIBRARY_PATH
  return env
}

/**
 * Run `cmd` in a new terminal window in `cwd` ($TERMINAL first, then the first one installed).
 * Returns the terminal's name.
 */
export function openTerminal(cwd: string, cmd: string[]): string {
  const preferred = process.env.TERMINAL ? basename(process.env.TERMINAL) : ''
  const order = [
    ...TERMINALS.filter(([bin]) => bin === preferred),
    ...TERMINALS.filter(([bin]) => bin !== preferred)
  ]
  for (const [bin, args] of order) {
    const path = find(bin)
    if (!path) continue
    const child = spawn(path, args(cwd, cmd), {
      cwd,
      env: cleanEnv(),
      detached: true,
      stdio: 'ignore'
    })
    child.on('error', (err) => console.error(`[terminal] ${bin} failed:`, err))
    child.unref()
    return bin
  }
  throw new Error('No terminal emulator found (set $TERMINAL)')
}
