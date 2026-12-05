import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { McpAddRequest, PluginInfo, SkillInfo } from '../shared/types'
import { bundledClaude } from './claude/cliPath'

const CLAUDE_DIR = join(homedir(), '.claude')
/** Cross-tool skills (Antigravity, Codex) live here; ~/.claude/skills links into it */
const AGENTS_SKILLS = join(homedir(), '.agents', 'skills')

/** The Claude Code CLI used for `claude mcp …`: user install first, then the SDK's bundled binary. */
function claudeBin(): string {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN
  const local = join(homedir(), '.local', 'bin', 'claude')
  if (existsSync(local)) return local
  return bundledClaude()
}

function run(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(claudeBin(), args, { cwd, timeout: 60_000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message).trim()))
      else resolve(stdout.trim())
    })
  })
}

export async function addMcp(cwd: string, req: McpAddRequest): Promise<void> {
  const config =
    req.transport === 'stdio'
      ? { type: 'stdio', command: req.command, args: req.args ?? [], env: req.env ?? {} }
      : { type: req.transport, url: req.url, headers: req.headers ?? {} }
  await run(cwd, ['mcp', 'add-json', req.name, JSON.stringify(config), '--scope', req.scope])
}

export async function removeMcp(cwd: string, name: string, scope?: string): Promise<void> {
  const args = ['mcp', 'remove', name]
  if (scope && ['user', 'project', 'local'].includes(scope)) args.push('--scope', scope)
  await run(cwd, args)
}

/** Read name/description from a SKILL.md frontmatter block (plain or YAML block scalars). */
function frontmatter(file: string): { name?: string; description?: string } {
  try {
    const text = readFileSync(file, 'utf8')
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
    if (!m) return {}
    const lines = m[1].split(/\r?\n/)
    const get = (k: string): string | undefined => {
      const i = lines.findIndex((l) => l.startsWith(`${k}:`))
      if (i < 0) return undefined
      const v = lines[i].slice(k.length + 1).trim()
      if (/^[|>][-+]?$/.test(v)) {
        // Block scalar: the value is the following indented lines.
        const body: string[] = []
        for (const l of lines.slice(i + 1)) {
          if (l.trim() && !/^\s/.test(l)) break
          body.push(l.trim())
        }
        return body.join(' ').trim()
      }
      return v.replace(/^["']|["']$/g, '')
    }
    return { name: get('name'), description: get('description') }
  } catch {
    return {}
  }
}

/** Follows symlinks: shared skills are linked into ~/.claude/skills, which Dirent.isDirectory() misses */
function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function realpath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function scanSkills(dir: string, source: SkillInfo['source'], plugin?: string): SkillInfo[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => isDir(join(dir, d.name)) && existsSync(join(dir, d.name, 'SKILL.md')))
    .map((d) => {
      const fm = frontmatter(join(dir, d.name, 'SKILL.md'))
      const name = fm.name ?? d.name
      return {
        id: plugin ? `${plugin}:${name}` : name,
        name,
        description: fm.description ?? '',
        source,
        plugin,
        path: join(dir, d.name),
        enabled: true
      }
    })
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

export function listPlugins(): PluginInfo[] {
  const installed = readJson<{
    plugins?: Record<string, { installPath: string; version: string }[]>
  }>(join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'), {})
  const enabled =
    readJson<{ enabledPlugins?: Record<string, boolean> }>(join(CLAUDE_DIR, 'settings.json'), {})
      .enabledPlugins ?? {}
  return Object.entries(installed.plugins ?? {}).map(([id, entries]) => {
    const e = entries[entries.length - 1]
    return {
      id,
      name: id.split('@')[0],
      version: e.version,
      enabled: enabled[id] !== false,
      path: e.installPath
    }
  })
}

/** The SDK refuses `enabledPlugins` in update_settings, so write the user's settings.json directly. */
export function setPluginEnabled(id: string, enabled: boolean): void {
  const file = join(CLAUDE_DIR, 'settings.json')
  const cur = readJson<Record<string, unknown>>(file, {})
  const plugins = (cur.enabledPlugins as Record<string, boolean> | undefined) ?? {}
  writeFileSync(
    file,
    JSON.stringify({ ...cur, enabledPlugins: { ...plugins, [id]: enabled } }, null, 2) + '\n'
  )
}

export function listSkills(cwd: string, disabled: string[]): SkillInfo[] {
  const all = [
    ...scanSkills(join(CLAUDE_DIR, 'skills'), 'user'),
    ...scanSkills(AGENTS_SKILLS, 'user'),
    ...scanSkills(join(cwd, '.claude', 'skills'), 'project'),
    ...scanSkills(join(cwd, '.agents', 'skills'), 'project'),
    ...listPlugins()
      .filter((p) => p.enabled)
      .flatMap((p) => scanSkills(join(p.path, 'skills'), 'plugin', p.name))
  ]
  // The same folder is often reachable from both the .claude and the .agents side
  const seen = new Set<string>()
  const skills = all.filter((s) => {
    const real = realpath(s.path)
    if (seen.has(real)) return false
    seen.add(real)
    return true
  })
  return skills.map((s) => ({ ...s, enabled: !disabled.includes(s.id) }))
}

/**
 * Scaffold a user skill in ~/.agents/skills (read by Antigravity) and link it into
 * ~/.claude/skills (Claude Code doesn't read ~/.agents); returns its folder.
 */
export function createSkill(name: string, description: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-|-$/g, '')
  if (!slug) throw new Error('名稱需要英數字')
  const dir = join(AGENTS_SKILLS, slug)
  const link = join(CLAUDE_DIR, 'skills', slug)
  if (existsSync(dir) || existsSync(link)) throw new Error(`已經有 ${slug} 這個 skill`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'SKILL.md'),
    `---\nname: ${slug}\ndescription: ${description.replace(/\n/g, ' ')}\n---\n\n# ${name}\n\n寫下 agent 使用這個 skill 時要遵循的步驟與規則。\n`
  )
  mkdirSync(join(CLAUDE_DIR, 'skills'), { recursive: true })
  symlinkSync(dir, link, 'dir')
  return dir
}
