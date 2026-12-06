/**
 * Carrying a work / study page's conversation from one engine to another (Claude Code →
 * Antigravity when the subscription ends, Antigravity → OpenCode when its quota runs out…).
 *
 * The app keeps its own short log of every page (`userData/transcripts/<appId>.jsonl`: what the
 * user said, the assistant's text, one line per tool call, each tagged with the engine), because
 * the agents can't read each other's transcripts. A page that predates the log gets its Claude
 * transcript copied in first (read from disk; no subscription needed). When an engine takes
 * over, it gets the turns it missed in front of its next message, and the log panel shows the
 * earlier turns above its own.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AppSession, ClaudeEvent, WorkEngine } from '../../shared/types'

export interface HandoffTurn {
  engine: WorkEngine
  role: 'user' | 'assistant' | 'tool'
  text: string
  at: number
}

export const ENGINE_NAMES: Record<WorkEngine, string> = {
  claude: 'Claude Code',
  agy: 'Antigravity',
  omp: 'OMP',
  opencode: 'OpenCode'
}

/** How much of the earlier conversation an engine is given (characters): local models have small contexts. */
const BUDGET: Record<WorkEngine, number> = {
  claude: 60_000,
  agy: 60_000,
  opencode: 30_000,
  omp: 12_000
}

const OPEN = '<earlier-conversation>'
const CLOSE = '</earlier-conversation>'

/** The user's own words of a message that went out with a hand-off in front */
export function stripHandoff(text: string): string {
  if (!text.startsWith(OPEN)) return text
  const end = text.indexOf(CLOSE)
  return end < 0 ? text : text.slice(end + CLOSE.length).trimStart()
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)

/** One line for a tool call, e.g. "Edited src/a.ts", "Ran `npm test`" */
export function toolLine(name: string, input: Record<string, unknown>): string {
  const s = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '')
  const line = ((): string => {
    switch (name) {
      case 'Bash':
        return `Ran \`${s('command')}\``
      case 'Read':
        return `Read ${s('file_path')}`
      case 'Write':
        return `Wrote ${s('file_path')}`
      case 'Edit':
      case 'MultiEdit':
        return `Edited ${s('file_path')}`
      case 'Grep':
      case 'Glob':
        return `Searched for ${s('pattern')}`
      case 'WebFetch':
        return `Fetched ${s('url')}`
      case 'WebSearch':
        return `Searched the web for ${s('query')}`
      case 'TodoWrite':
        return 'Updated the to-do list'
      default: {
        const first = Object.values(input).find((v) => typeof v === 'string')
        return `${name}${typeof first === 'string' && first ? ` ${first}` : ''}`
      }
    }
  })()
  return clip(line.replace(/\s+/g, ' '), 200)
}

/** Where Claude Code keeps a session's transcript */
export function claudeTranscriptPath(cwd: string, id: string): string {
  return join(homedir(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
}

type Legacy = (s: AppSession) => Promise<Omit<HandoffTurn, 'engine'>[]>

export class Transcripts {
  private seeding = new Map<string, Promise<void>>()

  constructor(
    private dir: string,
    /** A Claude page's turns from its transcript on disk (for pages older than the log) */
    private legacy: Legacy
  ) {}

  file(appId: string): string {
    return join(this.dir, `${appId}.jsonl`)
  }

  /** Drop this page's hand-off transcript so a cleared conversation starts fresh. */
  clear(appId: string): void {
    this.seeding.delete(appId)
    rmSync(this.file(appId), { force: true })
  }

  read(appId: string): HandoffTurn[] {
    const out: HandoffTurn[] = []
    if (!existsSync(this.file(appId))) return out
    for (const line of readFileSync(this.file(appId), 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line) as HandoffTurn)
      } catch {
        /* a torn last line */
      }
    }
    return out
  }

  private write(appId: string, turns: HandoffTurn[]): void {
    if (!turns.length) return
    try {
      mkdirSync(this.dir, { recursive: true })
      appendFileSync(this.file(appId), turns.map((t) => JSON.stringify(t)).join('\n') + '\n')
    } catch (err) {
      console.error('[handoff] could not save the transcript:', err)
    }
  }

  /** Copy a Claude page's earlier conversation in once, up to `before` (live turns come after). */
  private seed(s: AppSession, before = Infinity): Promise<void> {
    let p = this.seeding.get(s.id)
    if (!p) {
      p = (async () => {
        if (existsSync(this.file(s.id)) || !s.claudeSessionId) return
        try {
          const turns = (await this.legacy(s))
            .filter((t) => t.at < before)
            .map((t) => ({ ...t, engine: 'claude' as const }))
          this.write(s.id, turns)
        } catch (err) {
          console.error('[handoff] could not read the Claude transcript:', (err as Error).message)
        }
      })()
      this.seeding.set(s.id, p)
    }
    return p
  }

  /** A live event of a work / study page (history replays are not passed here). */
  record(s: AppSession, engine: WorkEngine, ev: ClaudeEvent): void {
    let turn: HandoffTurn | null = null
    const at = Date.now()
    if (ev.t === 'user' && ev.text.trim())
      turn = { engine, role: 'user', text: stripHandoff(ev.text), at }
    else if (ev.t === 'text' && ev.text.trim())
      turn = { engine, role: 'assistant', text: ev.text, at }
    else if (ev.t === 'tool-use' && !ev.parentId)
      turn = { engine, role: 'tool', text: toolLine(ev.name, ev.input), at }
    if (!turn) return
    const t = turn
    void this.seed(s, at).then(() => this.write(s.id, [t]))
  }

  /**
   * What `engine` needs when it starts on this page. `fresh`: it starts a new conversation
   * (nothing of its own to resume). `prior` = turns to show above its own in the log, ending
   * with a divider; `after` = turns from other engines after its own last one (when resuming);
   * `brief` = the turns it missed, to send in front of its next message ('' = nothing missed).
   * Null when the page has no history at all.
   */
  async handoff(
    s: AppSession,
    engine: WorkEngine,
    fresh: boolean
  ): Promise<{ prior: ClaudeEvent[]; after: ClaudeEvent[]; brief: string } | null> {
    await this.seed(s)
    const turns = this.read(s.id)
    if (!turns.length) return null
    const firstMine = fresh ? -1 : turns.findIndex((t) => t.engine === engine)
    let lastMine = -1
    if (!fresh)
      for (let i = turns.length - 1; i >= 0 && lastMine < 0; i--)
        if (turns[i].engine === engine) lastMine = i
    // Shown above: everything when starting fresh, else what came before its own first turn.
    const shown = firstMine < 0 ? turns : turns.slice(0, firstMine)
    // Shown below when resuming: turns on other engines since this agent's last turn.
    const trailing = lastMine >= 0 ? turns.slice(lastMine + 1) : []
    // Missed: everything when fresh; else the other engines' turns after its own last one.
    const missed = (lastMine < 0 ? turns : trailing).filter((t) => t.engine !== engine)
    return {
      prior: shown.length ? this.events(shown, engine, 'prior') : [],
      after: trailing.length ? this.events(trailing, engine, 'after') : [],
      brief: missed.length ? this.brief(s, missed, engine) : ''
    }
  }

  private events(turns: HandoffTurn[], engine: WorkEngine, prefix: string): ClaudeEvent[] {
    const out: ClaudeEvent[] = []
    let tools: string[] = []
    const flushTools = (at: number): void => {
      if (!tools.length) return
      out.push({
        t: 'text',
        blockKey: `${prefix}-t${out.length}`,
        text: tools.map((l) => `› ${l}`).join('\n'),
        at
      })
      tools = []
    }
    for (const t of turns) {
      if (t.role === 'tool') {
        tools.push(t.text)
        continue
      }
      flushTools(t.at)
      out.push(
        t.role === 'user'
          ? { t: 'user', text: t.text, at: t.at }
          : { t: 'text', blockKey: `${prefix}-${out.length}`, text: t.text, at: t.at }
      )
    }
    flushTools(turns[turns.length - 1].at)
    const others = [...new Set(turns.map((t) => t.engine))]
      .filter((e) => e !== engine)
      .map((e) => ENGINE_NAMES[e])
    out.push({
      t: 'text',
      blockKey: `${prefix}-divider`,
      text: `*— Continued on ${ENGINE_NAMES[engine]}${others.length ? ` (the turns above ran on ${others.join(' and ')})` : ''} —*`
    })
    return out
  }

  private brief(s: AppSession, missed: HandoffTurn[], engine: WorkEngine): string {
    const lines: string[] = []
    let size = 0
    let cut = false
    for (let i = missed.length - 1; i >= 0; i--) {
      const t = missed[i]
      const line =
        t.role === 'tool'
          ? `  - ${t.text}`
          : `${t.role === 'user' ? 'User' : 'Assistant'}: ${clip(t.text, 4000)}`
      if (size + line.length > BUDGET[engine]) {
        cut = true
        break
      }
      lines.unshift(line)
      size += line.length + 1
    }
    const from = [...new Set(missed.map((t) => ENGINE_NAMES[t.engine]))].join(' and ')
    const files = [`${this.file(s.id)} (JSON lines)`]
    if (s.claudeSessionId) {
      const claude = claudeTranscriptPath(s.cwd, s.claudeSessionId)
      if (existsSync(claude)) files.push(`${claude} (Claude Code's own transcript)`)
    }
    return [
      OPEN,
      `This conversation ran on ${from} until now; you are taking it over. Below is what happened since you last saw it, oldest first (tool calls shortened to one line${cut ? '; older turns left out' : ''}). The full log: ${files.join('; ')}. Read it only if you need details. Carry on from where it left off; the user's new message follows.`,
      '',
      ...(cut ? ['(… earlier turns left out)'] : []),
      ...lines,
      CLOSE
    ].join('\n')
  }
}
