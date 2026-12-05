import { execFileSync } from 'node:child_process'
import { accessSync, constants, readdirSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

/**
 * The Claude Code binary bundled with the Agent SDK (its platform package). In the packaged app it
 * lives in app.asar.unpacked — a binary can't run from inside the asar archive — while the SDK's
 * own lookup would find the asar path, so the app always passes a path explicitly.
 */
export function bundledClaude(): string {
  const require = createRequire(import.meta.url)
  const pkg = require.resolve(
    `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`
  )
  return join(dirname(pkg), 'claude').replace(/app\.asar([/\\])/, 'app.asar.unpacked$1')
}

/** Global npm bins of the installed nvm Node versions, newest first (npm -g installs live there) */
function nvmBins(): string[] {
  const root = join(homedir(), '.nvm', 'versions', 'node')
  try {
    return readdirSync(root)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((v) => join(root, v, 'bin'))
  } catch {
    return []
  }
}

/** Where to look for programs: PATH, plus the usual user folders a desktop launch may leave out */
export function findProgram(bin: string): string | null {
  const dirs = [
    ...(process.env.PATH ?? '').split(delimiter),
    join(homedir(), '.local', 'bin'),
    join(homedir(), '.claude', 'local'),
    join(homedir(), '.opencode', 'bin'),
    ...nvmBins(),
    '/usr/local/bin',
    '/usr/bin'
  ]
  for (const dir of dirs.filter(Boolean)) {
    const p = join(dir, bin)
    try {
      accessSync(p, constants.X_OK)
      return p
    } catch {
      // not here
    }
  }
  return null
}

/**
 * The program that runs a coding agent's ACP server: the configured command (a path, or a name
 * looked up in PATH and the usual folders), and for OpenCode also the desktop app's own CLI
 * (/opt/OpenCode, or the newest under ~/.config/ai.opencode.desktop/cli) — the npm build lags
 * behind it and can't open the desktop app's database.
 */
export function agentCommand(engine: string, configured: string): string {
  const c = configured || engine
  if (c.includes('/')) return c
  const found = findProgram(c)
  if (found) return found
  if (engine === 'opencode') {
    const root = join(homedir(), '.config', 'ai.opencode.desktop', 'cli')
    let desktop: string[] = []
    try {
      desktop = readdirSync(root)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        .map((v) => join(root, v, 'opencode-cli'))
    } catch {
      // no desktop app
    }
    for (const p of ['/opt/OpenCode/resources/opencode-cli', ...desktop]) {
      try {
        accessSync(p, constants.X_OK)
        return p
      } catch {
        // not here
      }
    }
  }
  return c
}

/** The user's own `claude` (same login, kept up to date), else the one bundled with the SDK */
export function claudeCli(): string {
  return findProgram('claude') ?? bundledClaude()
}

/** `claude --version` → [2, 1, 322], cached per binary file (an update installs a new file) */
const versions = new Map<string, number[] | null>()
function versionOf(path: string): number[] | null {
  let key: string
  try {
    const real = realpathSync(path)
    key = `${real}:${statSync(real).mtimeMs}`
  } catch {
    return null
  }
  if (!versions.has(key)) {
    let v: number[] | null = null
    try {
      const out = execFileSync(path, ['--version'], { encoding: 'utf8', timeout: 10_000 })
      const m = /(\d+)\.(\d+)\.(\d+)/.exec(out)
      v = m ? m.slice(1).map(Number) : null
    } catch {
      // not runnable
    }
    versions.set(key, v)
  }
  return versions.get(key) ?? null
}

const newer = (a: number[], b: number[]): boolean => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

/**
 * The Claude Code to run: the user's own install when it is at least as new as the bundled one.
 * It updates itself, so new models (and the latest `fable`/`opus`… aliases) show up without
 * rebuilding the app; the bundled CLI only moves when the SDK package is updated.
 */
export function currentClaude(): string {
  const bundled = bundledClaude()
  const own = findProgram('claude')
  if (!own) return bundled
  const ov = versionOf(own)
  if (!ov) return bundled
  const bv = versionOf(bundled)
  return bv && newer(bv, ov) ? bundled : realpathSync(own)
}

/** Query options pointing the SDK at the Claude Code to run (see currentClaude) */
export const cliOptions = (): { pathToClaudeCodeExecutable: string } => ({
  pathToClaudeCodeExecutable: currentClaude()
})
