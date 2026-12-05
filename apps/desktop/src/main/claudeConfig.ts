import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { ConfigScope, HookEntry, MemoryFile } from '../shared/types'

const CLAUDE_DIR = join(homedir(), '.claude')

/** Claude Code keys per-project data by the cwd with every non-alphanumeric character as "-". */
function autoMemoryDir(cwd: string): string {
  return join(CLAUDE_DIR, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), 'memory')
}

function fixedMemoryFiles(cwd: string): Omit<MemoryFile, 'exists'>[] {
  return [
    { path: join(CLAUDE_DIR, 'CLAUDE.md'), scope: 'user', label: '~/.claude/CLAUDE.md' },
    // Read by Claude Code and by the ACP agents (Antigravity, OpenCode…) alike
    { path: join(cwd, 'AGENTS.md'), scope: 'project', label: 'AGENTS.md' },
    { path: join(cwd, 'CLAUDE.md'), scope: 'project', label: 'CLAUDE.md' },
    { path: join(cwd, '.claude', 'CLAUDE.md'), scope: 'project', label: '.claude/CLAUDE.md' },
    { path: join(cwd, 'CLAUDE.local.md'), scope: 'local', label: 'CLAUDE.local.md' }
  ]
}

/** Instruction and memory files Claude Code loads for this project; MEMORY.md is always listed. */
export async function listMemory(cwd: string): Promise<MemoryFile[]> {
  const fixed = fixedMemoryFiles(cwd).map((f) => ({ ...f, exists: existsSync(f.path) }))
  const dir = autoMemoryDir(cwd)
  let auto: MemoryFile[] = []
  try {
    auto = (await readdir(dir))
      .filter((n) => n.endsWith('.md'))
      .sort((a, b) => (a === 'MEMORY.md' ? -1 : b === 'MEMORY.md' ? 1 : a.localeCompare(b)))
      .map((n) => ({ path: join(dir, n), scope: 'auto', label: n, exists: true }))
  } catch {
    // no auto memory for this project yet
  }
  if (!auto.some((f) => f.label === 'MEMORY.md'))
    auto.unshift({ path: join(dir, 'MEMORY.md'), scope: 'auto', label: 'MEMORY.md', exists: false })
  return [...fixed, ...auto]
}

/**
 * Only the files listed above (plus new *.md files directly in the auto-memory folder) may be
 * read or written, so a compromised renderer can't touch arbitrary paths.
 */
function checkMemoryPath(cwd: string, path: string): 'fixed' | 'auto' {
  const p = resolve(path)
  if (fixedMemoryFiles(cwd).some((f) => f.path === p)) return 'fixed'
  if (dirname(p) === autoMemoryDir(cwd) && /^[\w.-]+\.md$/.test(basename(p))) return 'auto'
  throw new Error('不允許存取這個路徑')
}

export async function readMemory(cwd: string, path: string): Promise<string> {
  checkMemoryPath(cwd, path)
  try {
    return await readFile(path, 'utf8')
  } catch {
    return ''
  }
}

export async function writeMemory(cwd: string, path: string, text: string): Promise<void> {
  checkMemoryPath(cwd, path)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

export async function deleteMemory(cwd: string, path: string): Promise<void> {
  if (checkMemoryPath(cwd, path) !== 'auto') throw new Error('只能刪除 auto-memory 檔案')
  await rm(path)
}

/* ---------------- hooks ---------------- */

interface HookCommand {
  type: string
  command?: string
  timeout?: number
  [k: string]: unknown
}
interface HookGroup {
  matcher?: string
  hooks: HookCommand[]
  [k: string]: unknown
}
type HooksConfig = Record<string, HookGroup[]>

export function settingsFiles(cwd: string): Record<ConfigScope, string> {
  return {
    user: join(CLAUDE_DIR, 'settings.json'),
    project: join(cwd, '.claude', 'settings.json'),
    local: join(cwd, '.claude', 'settings.local.json')
  }
}

async function readSettings(file: string): Promise<Record<string, unknown>> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return {}
  }
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error(`${file} 不是有效的 JSON，為了安全不做修改`)
  }
}

/** Replace only the "hooks" key; keep a .bak of the previous file. */
async function writeHooks(file: string, hooks: HooksConfig): Promise<void> {
  const data = await readSettings(file)
  if (Object.keys(hooks).length) data.hooks = hooks
  else delete data.hooks
  await mkdir(dirname(file), { recursive: true })
  if (existsSync(file)) await copyFile(file, `${file}.bak`)
  await writeFile(file, JSON.stringify(data, null, 2) + '\n')
}

async function readHooks(file: string): Promise<HooksConfig> {
  const h = (await readSettings(file)).hooks
  return h && typeof h === 'object' ? (h as HooksConfig) : {}
}

export async function listHooks(cwd: string): Promise<HookEntry[]> {
  const out: HookEntry[] = []
  for (const [scope, file] of Object.entries(settingsFiles(cwd)) as [ConfigScope, string][]) {
    let hooks: HooksConfig
    try {
      hooks = await readHooks(file)
    } catch {
      continue
    }
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups)) continue
      groups.forEach((g, gi) =>
        (g.hooks ?? []).forEach((h, hi) =>
          out.push({
            id: `${scope}:${event}:${gi}:${hi}`,
            scope,
            event,
            matcher: g.matcher ?? '',
            type: h.type,
            command: h.command ?? '',
            timeout: h.timeout
          })
        )
      )
    }
  }
  return out
}

async function removeHook(cwd: string, id: string): Promise<void> {
  const [scope, event, gi, hi] = id.split(':')
  const file = settingsFiles(cwd)[scope as ConfigScope]
  if (!file) throw new Error('未知的 scope')
  const hooks = await readHooks(file)
  const group = hooks[event]?.[Number(gi)]
  if (!group?.hooks?.[Number(hi)]) throw new Error('找不到這個 hook，可能已被修改，請重新整理')
  group.hooks.splice(Number(hi), 1)
  if (!group.hooks.length) hooks[event].splice(Number(gi), 1)
  if (!hooks[event].length) delete hooks[event]
  await writeHooks(file, hooks)
}

export async function saveHook(
  cwd: string,
  entry: Omit<HookEntry, 'id'>,
  replaceId?: string
): Promise<HookEntry[]> {
  if (!entry.event || !entry.command.trim()) throw new Error('需要事件與指令')
  if (replaceId) await removeHook(cwd, replaceId)
  const file = settingsFiles(cwd)[entry.scope]
  const hooks = await readHooks(file)
  const groups = (hooks[entry.event] ??= [])
  const matcher = entry.matcher.trim()
  let group = groups.find((g) => (g.matcher ?? '') === matcher)
  if (!group) {
    group = matcher ? { matcher, hooks: [] } : { hooks: [] }
    groups.push(group)
  }
  const cmd: HookCommand = { type: entry.type || 'command', command: entry.command.trim() }
  if (entry.timeout) cmd.timeout = entry.timeout
  group.hooks.push(cmd)
  await writeHooks(file, hooks)
  return listHooks(cwd)
}

export async function deleteHook(cwd: string, id: string): Promise<HookEntry[]> {
  await removeHook(cwd, id)
  return listHooks(cwd)
}
