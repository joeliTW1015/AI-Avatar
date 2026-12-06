import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, isAbsolute, sep } from 'node:path'
import { deleteSession } from '@anthropic-ai/claude-agent-sdk'
import { app } from 'electron'
import type { AppSession, NewSessionRequest, SessionMode } from '../../shared/types'

/** Where chat and study sessions keep their files: ~/AI_Avatar/Chat/<name>, ~/AI_Avatar/Study/<name> */
export const SESSIONS_HOME = join(homedir(), 'AI_Avatar')
const MODE_DIR: Record<Exclude<SessionMode, 'work'>, string> = { chat: 'Chat', study: 'Study' }

/** A folder name from a session name: no path separators or characters that trouble shells. */
function folderName(name: string): string {
  const clean = name
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 60)
    .trim()
  return clean || 'session'
}

/** Whether `dir` is strictly inside the folder the app owns for `mode` (so it may be deleted). */
export function ownedFolder(mode: SessionMode, dir: string): boolean {
  if (mode === 'work') return false
  const base = join(SESSIONS_HOME, MODE_DIR[mode])
  const r = relative(base, dir)
  return !!r && !r.startsWith('..') && !isAbsolute(r) && !r.includes(sep)
}

/**
 * The app's own list of sessions (userData/sessions.json). Every page shows one of these; a
 * session knows its mode, its folder (a project for work, its own folder for chat / study), the
 * document it studies and the Claude Code transcript behind it.
 */
export class SessionRegistry {
  private file = join(app.getPath('userData'), 'sessions.json')
  private items = new Map<string, AppSession>()

  constructor() {
    try {
      if (existsSync(this.file)) {
        const list = JSON.parse(readFileSync(this.file, 'utf8')) as AppSession[]
        for (const s of list) this.items.set(s.id, s)
      }
    } catch (err) {
      console.error('[sessions] unreadable, starting empty:', err)
    }
  }

  list(): AppSession[] {
    return [...this.items.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt)
  }

  get(id: string): AppSession | undefined {
    return this.items.get(id)
  }

  /** The session already holding a Claude Code transcript */
  byClaudeId(claudeId: string): AppSession | undefined {
    return [...this.items.values()].find((s) => s.claudeSessionId === claudeId)
  }

  create(req: NewSessionRequest): AppSession {
    const name = req.name.trim()
    if (!name) throw new Error('A session needs a name')
    let cwd: string
    if (req.mode === 'work') {
      if (!req.cwd) throw new Error('Pick a project folder')
      cwd = req.cwd
    } else {
      if (req.mode === 'study' && !req.doc && !req.folder)
        throw new Error('Pick a folder or a file to study')
      cwd = this.newFolder(req.mode, name)
    }
    const now = Date.now()
    const s: AppSession = {
      id: randomUUID().slice(0, 12),
      name,
      mode: req.mode,
      cwd,
      ...(req.mode === 'study' && req.folder
        ? { folder: req.folder }
        : req.doc
          ? { doc: req.doc }
          : {}),
      claudeSessionId: req.claudeSessionId ?? null,
      // A new piece of work gets a chapter title with its first message ('' = still to name).
      ...(req.mode === 'work' && !req.claudeSessionId ? { chapter: '' } : {}),
      createdAt: now,
      lastUsedAt: now
    }
    this.items.set(s.id, s)
    this.save()
    return s
  }

  update(id: string, patch: Partial<Omit<AppSession, 'id' | 'mode' | 'createdAt'>>): void {
    const s = this.items.get(id)
    if (!s) return
    const next = { ...s, ...patch }
    if (JSON.stringify(next) === JSON.stringify(s)) return
    this.items.set(id, next)
    this.save()
  }

  /**
   * Delete a session: its Claude Code transcript and, for chat / study, its own folder. A work
   * session's project folder and a studied document are never touched.
   */
  async delete(id: string): Promise<void> {
    const s = this.items.get(id)
    if (!s) return
    if (s.claudeSessionId) {
      await deleteSession(s.claudeSessionId, { dir: s.cwd }).catch((err) =>
        console.error('[sessions] transcript not deleted:', err)
      )
    }
    if (ownedFolder(s.mode, s.cwd)) rmSync(s.cwd, { recursive: true, force: true })
    rmSync(join(app.getPath('userData'), 'transcripts', `${id}.jsonl`), { force: true })
    rmSync(join(app.getPath('userData'), 'chats', `${id}.jsonl`), { force: true })
    this.items.delete(id)
    this.save()
  }

  /** A fresh folder under ~/AI_Avatar/<Mode>/ named after the session (-2, -3… if taken). */
  private newFolder(mode: Exclude<SessionMode, 'work'>, name: string): string {
    const base = join(SESSIONS_HOME, MODE_DIR[mode])
    mkdirSync(base, { recursive: true })
    const stem = folderName(name)
    let dir = join(base, stem)
    for (let n = 2; existsSync(dir); n++) dir = join(base, `${stem}-${n}`)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  private save(): void {
    try {
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.list(), null, 2))
      renameSync(tmp, this.file)
    } catch (err) {
      console.error('[sessions] could not save:', err)
    }
  }
}
