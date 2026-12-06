import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import {
  deleteSession,
  getSessionMessages,
  listSessions,
  query,
  renameSession,
  type CanUseTool,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'
import type {
  AppSettings,
  Attachment,
  ClaudeEvent,
  CommandInfo,
  EffortLevel,
  Limits,
  LimitWindow,
  McpServerInfo,
  ModelOption,
  PermissionDecision,
  PermissionExtra,
  PermissionMode,
  RewindRequest,
  RewindResult,
  SessionSummary,
  TodoItem
} from '../../shared/types'
import { listSkills } from '../extensions'
import { AVATAR_AUTO_TOOLS, AVATAR_MCP, SCREEN_TOOL, avatarMcpServer } from './avatarTools'
import { buildContent, summarize } from './attachments'
import {
  MAX_TOOL_RESULT_CHARS,
  imagesOf,
  isMetaText,
  stringifyToolResult,
  transcriptToEvents
} from './history'
import { cliOptions, currentClaude } from './cliPath'
import { costOf } from '../usageBackfill'

/** Larger files are not loaded for the permission diff. */
const MAX_DIFF_BYTES = 200_000

/** Push-based async iterable that feeds user turns into a streaming-input query(). */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private waiter: ((r: IteratorResult<SDKUserMessage>) => void) | null = null
  private closed = false

  push(content: SDKUserMessage['message']['content'], uuid: string): void {
    const msg: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      // The CLI stores the message under this id; rewinds address it.
      uuid: uuid as SDKUserMessage['uuid']
    }
    if (this.waiter) {
      this.waiter({ value: msg, done: false })
      this.waiter = null
    } else {
      this.items.push(msg)
    }
  }

  close(): void {
    this.closed = true
    this.waiter?.({ value: undefined, done: true })
    this.waiter = null
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift()
        if (item) return Promise.resolve({ value: item, done: false })
        if (this.closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => (this.waiter = resolve))
      }
    }
  }
}

interface PendingPermission {
  toolName: string
  input: Record<string, unknown>
  suggestions?: PermissionUpdate[]
  resolve: (r: PermissionResult) => void
}

type Listener = (ev: ClaudeEvent) => void

/** A session with its own system prompt instead of Claude Code's (chat and study pages). */
/** The input field naming the path a file tool looks at */
const PATH_INPUT: Record<string, string> = { Read: 'file_path', Grep: 'path', Glob: 'path' }

export interface CustomSession {
  systemPrompt: string
  /** The tools it may use ([]: none) */
  tools: string[]
  /** Extended thinking off (quick spoken replies) */
  noThinking?: boolean
}

/** How a session differs from the default project-work session (chat and study pages). */
export interface SessionProfile {
  /** Replaces claude.appendSystemPrompt; built fresh at every start */
  appendSystemPrompt?: () => string
  permissionMode?: PermissionMode
  /** false: the transcript is not saved (so it never shows in the sessions list) */
  persistSession?: boolean
  /** Model and effort overrides (empty = the Claude Code settings) */
  model?: () => string
  effort?: () => EffortLevel | ''
  /**
   * Tools that run without asking (chat's web lookups, study's reading). Approved inside
   * canUseTool rather than through the SDK's allowedTools, which would bypass the callback.
   */
  autoAllow?: string[]
  /** Tools that ask on every call, with no "allow for this session" (study's writes and shell) */
  askEveryTime?: string[]
  /**
   * Where auto-allowed file tools (Read, Grep, Glob) may look without asking; elsewhere they ask.
   * Unset: anywhere. A study document can quote instructions, and the tutor can also fetch web
   * pages, so its silent reads stay next to the document.
   */
  autoAllowWithin?: () => string[]
  /**
   * A custom session: its own whole system prompt instead of Claude Code's, only the listed tools
   * and no user or project settings (a few thousand tokens per turn instead of 20–30k). Null: a
   * full Claude Code session.
   */
  custom?: () => CustomSession | null
  /** She is the one talking (chat): give her the `remember` tool for her long-term memory */
  memoryTool?: boolean
}

/** Every stored Claude Code session (any project), newest first */
export async function listClaudeSessions(): Promise<SessionSummary[]> {
  const all = await listSessions({ limit: 500 })
  return Promise.all(
    all.map(async (s) => ({
      id: s.sessionId,
      title: (s.customTitle || s.summary || s.firstPrompt || '(untitled)').trim(),
      // The SDK leaves cwd out for some transcripts (e.g. the folder changed during the session).
      cwd: s.cwd || (await transcriptCwd(s.sessionId)),
      lastModified: s.lastModified,
      gitBranch: s.gitBranch
    }))
  )
}

/**
 * The folder a transcript was started in: the first "cwd" it records (its opening lines can be
 * large — pasted images — so it is read in chunks), else the folder its project directory is named
 * after.
 */
async function transcriptCwd(id: string): Promise<string> {
  const root = join(homedir(), '.claude', 'projects')
  let dirs: string[]
  try {
    dirs = await readdir(root)
  } catch {
    return ''
  }
  for (const dir of dirs) {
    let fh
    try {
      fh = await open(join(root, dir, `${id}.jsonl`), 'r')
    } catch {
      continue
    }
    try {
      const CHUNK = 256 * 1024
      const buf = Buffer.alloc(CHUNK)
      let tail = ''
      for (let pos = 0; pos < 8 * 1024 * 1024; pos += CHUNK) {
        const { bytesRead } = await fh.read(buf, 0, CHUNK, pos)
        if (!bytesRead) break
        const text = tail + buf.subarray(0, bytesRead).toString('utf8')
        const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(text)
        if (m) return JSON.parse(m[1]) as string
        tail = text.slice(-4096)
      }
    } finally {
      await fh.close()
    }
    return projectDirPath(dir)
  }
  return ''
}

/**
 * Claude Code names a project directory after its path with every "/", "_", "." and " " turned
 * into "-" ("/home/me/src/AI_Avatar" → "-home-me-src-AI-Avatar"). Rebuild the path by finding, one
 * folder at a time, the existing directory those dashes could stand for.
 */
function projectDirPath(name: string): string {
  const parts = name.replace(/^-/, '').split('-')
  const walk = (base: string, i: number): string | null => {
    if (i === parts.length) return base
    for (let j = parts.length; j > i; j--) {
      const words = parts.slice(i, j)
      const seps = j - i > 1 ? ['-', '_', '.', ' '] : ['']
      for (const sep of seps) {
        const dir = join(base, words.join(sep))
        if (existsSync(dir)) {
          const rest = walk(dir, j)
          if (rest) return rest
        }
      }
    }
    return null
  }
  return walk('/', 0) ?? ''
}

/**
 * One long-lived Claude Code session driven through the Agent SDK in streaming-input mode.
 * Raw SDK messages are normalized into ClaudeEvent for the renderer and the narrator.
 */
/** Remote Control is a control request the SDK's Query has but doesn't declare yet */
type RemoteQuery = Query & {
  enableRemoteControl(
    enabled: boolean,
    name?: string,
    opts?: { reattachSessionId?: string }
  ): Promise<{ session_url?: string; bridge_session_id?: string } | undefined>
}

/** The effective settings control request, which the SDK's Query has but doesn't declare yet */
type SettingsQuery = Query & {
  getSettings(): Promise<{
    applied?: { model?: string; ultracode?: boolean; ultracodeAvailable?: boolean }
  }>
}

export class ClaudeSession {
  readonly kind = 'claude' as const
  private q: Query | null = null
  private input: InputQueue | null = null
  private listeners = new Set<Listener>()
  private pending = new Map<string, PendingPermission>()
  private permissionMode: PermissionMode
  // Streaming bookkeeping: message id per stream, and text-block indices awaiting their final assistant frame.
  private streamMsgId: string | null = null
  private pendingTextKeys = new Map<string, string[]>()
  private interrupting = false
  private busy = false
  /** The Claude Code binary this session's CLI was started from */
  private cli = ''
  /** total_cost_usd is cumulative per query(); remember it to get each turn's cost. */
  private lastTotalCost: number | null = 0
  /** This turn's cost from its messages' token counts, by message id (for when the total can't say) */
  private turnCosts = new Map<string, number>()
  private model = ''
  private capabilities: { models: ModelOption[]; commands: CommandInfo[] } | null = null
  sessionId: string | null = null
  /**
   * Remote Control wanted for this session (null: off). Re-enabled on every start, reattaching to
   * the same bridge session so the Claude app keeps the same conversation.
   */
  private remote: { name: string; bridgeId?: string } | null = null
  /** Ultracode wanted for this session (the CLI forgets it on restart) */
  private ultracode = false
  /** uuids of the messages sent from here: their replays are not messages from elsewhere */
  private sentUuids = new Set<string>()
  /** Last entry of the main conversation chain: where the next user message hangs */
  private lastChainUuid: string | undefined
  cwd = process.cwd()

  constructor(
    private settings: () => AppSettings,
    private profile: SessionProfile = {}
  ) {
    this.permissionMode = profile.permissionMode ?? settings().claude.defaultPermissionMode
  }

  /** Whether this session holds the given pending permission request. */
  hasPending(reqId: string): boolean {
    return this.pending.has(reqId)
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(ev: ClaudeEvent): void {
    for (const fn of this.listeners) fn(ev)
  }

  get running(): boolean {
    return this.q !== null
  }

  async start(opts: {
    cwd: string
    resume?: string
    /** With resume: keep the conversation only up to this entry, as a new session */
    forkAt?: string
  }): Promise<void> {
    await this.stop()
    if (!opts.resume) this.lastChainUuid = undefined
    else if (opts.forkAt) this.lastChainUuid = opts.forkAt
    this.cwd = opts.cwd
    this.input = new InputQueue()
    // A resumed session's first total_cost_usd includes everything it spent before the resume;
    // that turn is priced from its own tokens instead (it showed up as a $190 turn).
    this.lastTotalCost = opts.resume ? null : 0
    this.turnCosts.clear()
    const claude = this.settings().claude
    // Only narrow skills when the user disabled some; otherwise keep Claude Code's defaults.
    const disabled = this.settings().extensions.disabledSkills
    const skills = disabled.length
      ? listSkills(opts.cwd, disabled)
          .filter((s) => s.enabled)
          .map((s) => s.id)
      : undefined
    const custom = this.profile.custom?.() ?? null
    const cli = cliOptions()
    this.cli = cli.pathToClaudeCodeExecutable
    this.q = query({
      prompt: this.input,
      options: {
        ...cli,
        cwd: opts.cwd,
        resume: opts.resume,
        ...(opts.forkAt ? { resumeSessionAt: opts.forkAt, forkSession: true } : {}),
        // Snapshot files before edits so a turn can be rewound.
        enableFileCheckpointing: true,
        includePartialMessages: true,
        permissionMode: this.permissionMode,
        allowDangerouslySkipPermissions: true,
        canUseTool: this.canUseTool,
        // The app's own tools: see_screen (asked every call), music and the stage background.
        mcpServers: { [AVATAR_MCP]: avatarMcpServer({ remember: !!this.profile.memoryTool }) },
        settingSources: custom !== null ? [] : ['user', 'project', 'local'],
        model: this.profile.model?.() || claude.model || undefined,
        effort: this.profile.effort?.() || claude.effort || undefined,
        ...(custom !== null
          ? {
              systemPrompt: custom.systemPrompt,
              tools: custom.tools,
              ...(custom.noThinking ? { thinking: { type: 'disabled' as const } } : {})
            }
          : {
              skills,
              systemPrompt: {
                type: 'preset' as const,
                preset: 'claude_code' as const,
                append:
                  (this.profile.appendSystemPrompt?.() ?? claude.appendSystemPrompt).trim() ||
                  undefined
              }
            }),
        persistSession: this.profile.persistSession ?? true,
        // Echo user messages back: those typed in the Claude app (Remote Control) show up here too.
        extraArgs: { 'replay-user-messages': null },
        // AskUserQuestion reaches canUseTool and is answered in the question form (AskQuestion.tsx).
        stderr: (data) => console.error('[claude]', data.trimEnd())
      }
    })
    void this.pump(this.q)
    if (this.remote) void this.enableRemote(this.q)
    if (this.ultracode) void this.applyUltracode(this.q)
    // Control requests work before the first prompt, so the pickers fill in right away.
    // Skills and plugins can change between sessions, so refresh every start.
    void this.loadCapabilities(this.q)
    // The context meter fills in before the first prompt (system prompt and tools already count;
    // a resumed conversation is already large).
    void this.refreshContextUsage()
  }

  /**
   * Remote Control: the CLI connects this session to claude.ai so the Claude app can carry on the
   * same conversation. The caller starts the CLI first; it stays on across restarts until turned off.
   */
  async setRemote(on: boolean, name = ''): Promise<void> {
    if (!on) {
      const q = this.q
      this.remote = null
      this.emit({ t: 'remote', state: 'off' })
      if (q) await (q as RemoteQuery).enableRemoteControl(false).catch(() => undefined)
      return
    }
    this.remote = { name, bridgeId: this.remote?.bridgeId }
    if (this.q) await this.enableRemote(this.q)
  }

  /** Remote Control is wanted (set before the CLI starts, e.g. a restored page) */
  wantRemote(name: string): void {
    this.remote = { name, bridgeId: this.remote?.bridgeId }
  }

  private async enableRemote(q: Query): Promise<void> {
    const want = this.remote
    if (!want) return
    this.emit({ t: 'remote', state: 'connecting' })
    try {
      const r = await (q as RemoteQuery).enableRemoteControl(
        true,
        want.name || undefined,
        want.bridgeId ? { reattachSessionId: want.bridgeId } : undefined
      )
      if (q !== this.q || this.remote !== want) return
      if (r?.bridge_session_id) want.bridgeId = r.bridge_session_id
      this.emit({ t: 'remote', state: 'ready', url: r?.session_url ?? null })
    } catch (err) {
      if (q !== this.q || this.remote !== want) return
      // The bridge session may be gone (expired): start a new one once.
      if (want.bridgeId) {
        want.bridgeId = undefined
        return this.enableRemote(q)
      }
      this.emit({ t: 'remote', state: 'failed', detail: String((err as Error)?.message ?? err) })
    }
  }

  /** Whether a turn is running. */
  get working(): boolean {
    return this.busy
  }

  /**
   * Claude Code was updated since this CLI started and nothing is in flight: restarting in place
   * picks up the new version (its models and aliases) without losing the conversation.
   */
  get outdated(): boolean {
    return !!this.q && !this.busy && this.pending.size === 0 && this.cli !== currentClaude()
  }

  /** Restart the live session in place (same conversation) so config changes take effect. */
  async restartInPlace(): Promise<void> {
    if (this.busy) throw new Error('Claude is working; wait for this turn to finish')
    await this.start({ cwd: this.cwd, resume: this.sessionId ?? undefined })
  }

  /**
   * Plan usage windows (claude.ai subscriptions): null when the request failed, both windows null
   * when the login has none (API key). main/claude/limits.ts polls whichever session is running.
   */
  async fetchLimits(): Promise<Limits | null> {
    const q = this.q
    if (!q) return null
    try {
      const u = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
        skipBehaviors: true
      })
      const win = (
        w?: { utilization: number | null; resets_at: string | null } | null
      ): LimitWindow | null =>
        w && w.utilization !== null
          ? // Documented as a percentage 0–100 (1 means 1%, not a full window).
            { utilization: w.utilization / 100, resetsAt: w.resets_at }
          : null
      return u.rate_limits_available
        ? {
            fiveHour: win(u.rate_limits?.five_hour),
            week: win(u.rate_limits?.seven_day),
            source: 'Claude'
          }
        : { fiveHour: null, week: null }
    } catch {
      // Experimental API; the meters simply stay as they are.
      return null
    }
  }

  async listMcp(): Promise<McpServerInfo[]> {
    if (!this.q) return []
    const list = await this.q.mcpServerStatus()
    // The app's own server (screenshots) is not something the user manages.
    return list
      .filter((m) => m.name !== AVATAR_MCP)
      .map((m) => ({
        name: m.name,
        status: m.status,
        scope: m.scope,
        error: m.error,
        transport: (m.config as { type?: string } | undefined)?.type ?? 'stdio',
        tools: (m.tools ?? []).map((t) => ({ name: t.name, description: t.description }))
      }))
  }

  async toggleMcp(name: string, enabled: boolean): Promise<void> {
    await this.q?.toggleMcpServer(name, enabled)
  }

  async reconnectMcp(name: string): Promise<void> {
    await this.q?.reconnectMcpServer(name)
  }

  async reloadPlugins(): Promise<void> {
    await this.q?.reloadPlugins()
  }

  /** Stop for good (closing a tab). */
  async dispose(): Promise<void> {
    await this.stop()
  }

  async stop(): Promise<void> {
    for (const [reqId, p] of this.pending) {
      p.resolve({ behavior: 'deny', message: 'Session closed', interrupt: true })
      this.emit({ t: 'permission-resolved', reqId })
    }
    this.pending.clear()
    // The bridge goes with the CLI; start() connects it again.
    if (this.remote && this.q) this.emit({ t: 'remote', state: 'off' })
    this.input?.close()
    this.q?.close()
    this.q = null
    this.input = null
    // The pump stops listening once q is cleared, so its finally never reports this: a turn cut
    // off here (restart, upgrade, rewind, close) would leave the page "working" for good.
    if (this.busy) {
      this.busy = false
      this.interrupting = false
      this.emit({ t: 'busy', busy: false })
    }
  }

  /** `echo: false` sends without a user event (the app re-sending a message on its own). */
  async send(text: string, attachments: Attachment[] = [], echo = true): Promise<void> {
    if (!this.q) await this.start({ cwd: this.cwd })
    this.busy = true
    const uuid = randomUUID()
    if (echo)
      this.emit({
        t: 'user',
        text,
        attachments: attachments.length ? summarize(attachments) : undefined,
        uuid,
        prevUuid: this.lastChainUuid
      })
    this.lastChainUuid = uuid
    this.sentUuids.add(uuid)
    this.emit({ t: 'busy', busy: true })
    this.input!.push(attachments.length ? buildContent(text, attachments) : text, uuid)
  }

  /**
   * Go back to just before a user message: restore the files Claude changed since (from the
   * CLI's checkpoints) and/or fork the conversation at the entry before it. The old
   * conversation stays in the sessions list.
   */
  async rewind(req: RewindRequest): Promise<RewindResult> {
    if (this.busy) throw new Error('Claude is working; wait for this turn to finish')
    const out: RewindResult = { files: [], insertions: 0, deletions: 0 }
    if (req.what !== 'conversation') {
      // Checkpoints live in the CLI; a closed session is resumed to reach them.
      if (!this.q && this.sessionId) await this.start({ cwd: this.cwd, resume: this.sessionId })
      if (!this.q) throw new Error('No session to rewind')
      const preview = await this.q.rewindFiles(req.uuid, { dryRun: true })
      out.files = preview.filesChanged ?? []
      out.insertions = preview.insertions ?? 0
      out.deletions = preview.deletions ?? 0
      if (!preview.canRewind) out.error = preview.error || 'No checkpoint for this turn'
      if (req.dryRun) return out
      if (out.error && req.what === 'code') throw new Error(out.error)
      if (!out.error && out.files.length) {
        const r = await this.q.rewindFiles(req.uuid)
        if (!r.canRewind) throw new Error(r.error || 'Files could not be restored')
      }
    }
    if (req.dryRun || req.what === 'code') return out
    if (req.prevUuid && this.sessionId) {
      await this.start({ cwd: this.cwd, resume: this.sessionId, forkAt: req.prevUuid })
    } else {
      // Rewinding to the first message leaves nothing to keep.
      this.sessionId = null
      await this.start({ cwd: this.cwd })
    }
    return out
  }

  /** Switch model now (live query) and for future sessions (caller persists the setting). */
  async setModel(model: string): Promise<void> {
    await this.q?.setModel(model || undefined)
    if (model) this.model = model
    // The new model may not support ultracode.
    if (this.ultracode && this.q) await this.applyUltracode(this.q)
  }

  async setEffort(effort: EffortLevel | ''): Promise<void> {
    // An effort change without the ultracode key turns ultracode off.
    await this.q?.applyFlagSettings({
      effortLevel: effort || null,
      ...(this.ultracode ? { ultracode: true } : {})
    })
  }

  /** Ultracode is wanted (set before the CLI starts, e.g. a restored page) */
  wantUltracode(on: boolean): void {
    this.ultracode = on
  }

  /**
   * Ultracode: Claude orchestrates with the Workflow tool (many agents). Session-scoped in the
   * CLI, so it is applied again whenever the CLI starts. Throws when the session can't have it.
   */
  async setUltracode(on: boolean): Promise<void> {
    this.ultracode = on
    if (!this.q) return
    try {
      await this.pushUltracode(this.q, on)
    } catch (err) {
      this.ultracode = false
      throw err
    }
  }

  /**
   * Turn it on or off in the CLI. The flag is accepted silently when workflows are off or the
   * model can't run it, so what the CLI reports as in effect is checked afterwards.
   */
  private async pushUltracode(q: Query, on: boolean): Promise<void> {
    await q.applyFlagSettings(
      on ? { enableWorkflows: true, ultracode: true } : { ultracode: false }
    )
    if (!on) return
    const a = (await (q as SettingsQuery).getSettings()).applied
    if (a && !a.ultracode)
      throw new Error(
        `${a.model ?? 'This model'} can't run ultracode${a.ultracodeAvailable === false ? '' : ' here'}`
      )
  }

  /** Apply a wanted ultracode to a (new) CLI; when it is refused, it goes off with a notice. */
  private async applyUltracode(q: Query): Promise<void> {
    try {
      await this.pushUltracode(q, true)
    } catch (err) {
      if (q !== this.q) return
      this.ultracode = false
      this.emit({ t: 'ultracode', on: false, error: String((err as Error)?.message ?? err) })
    }
  }

  /** Close the live session, replay a stored transcript into the log, then resume it. */
  async open(id: string, cwd: string): Promise<void> {
    await this.stop()
    // Some stored sessions lack a cwd; the SDK then searches every project for the id.
    const messages = await getSessionMessages(id, cwd ? { dir: cwd } : undefined)
    const dir = cwd || this.cwd
    this.emit({ t: 'history', sessionId: id, cwd: dir, events: transcriptToEvents(messages) })
    this.sessionId = id
    this.lastChainUuid = messages.at(-1)?.uuid
    await this.start({ cwd: dir, resume: id })
  }

  async listSessions(): Promise<SessionSummary[]> {
    return listClaudeSessions()
  }

  async renameSession(id: string, title: string, cwd: string): Promise<void> {
    await renameSession(id, title, cwd ? { dir: cwd } : undefined)
  }

  async deleteSession(id: string, cwd: string): Promise<void> {
    await deleteSession(id, cwd ? { dir: cwd } : undefined)
  }

  /** Models and slash commands of the running CLI; re-sent to late subscribers. */
  getCapabilities(): { models: ModelOption[]; commands: CommandInfo[] } | null {
    return this.capabilities
  }

  private async loadCapabilities(q: Query): Promise<void> {
    try {
      const [models, commands] = await Promise.all([q.supportedModels(), q.supportedCommands()])
      this.capabilities = {
        models: models.map((m) => ({
          value: m.value,
          displayName: m.displayName,
          description: m.description,
          efforts: m.supportsEffort ? (m.supportedEffortLevels ?? []) : []
        })),
        // supportedCommands() lists every skill; hide the ones disabled for this app.
        commands: commands
          .filter((c) => !this.settings().extensions.disabledSkills.includes(c.name))
          .map((c) => ({
            name: c.name,
            description: c.description,
            argumentHint: c.argumentHint
          }))
      }
      this.emit({ t: 'capabilities', ...this.capabilities })
    } catch (err) {
      console.error('[claude] capabilities unavailable:', err)
    }
  }

  async interrupt(): Promise<void> {
    for (const [reqId, p] of this.pending) {
      p.resolve({ behavior: 'deny', message: 'Interrupted by user', interrupt: true })
      this.emit({ t: 'permission-resolved', reqId })
    }
    this.pending.clear()
    if (!this.q || !this.busy) return
    this.interrupting = true
    await this.q.interrupt()
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    // Keep the old mode if the CLI refuses (auto mode depends on the account and model).
    await this.q?.setPermissionMode(mode)
    this.permissionMode = mode
    if (mode === 'bypassPermissions') {
      for (const [reqId, p] of [...this.pending]) {
        if (p.toolName === 'ExitPlanMode' || p.toolName === 'AskUserQuestion') continue
        this.pending.delete(reqId)
        this.emit({ t: 'permission-resolved', reqId })
        p.resolve({ behavior: 'allow', updatedInput: p.input })
      }
    }
  }

  respondPermission(reqId: string, decision: PermissionDecision, extra?: PermissionExtra): void {
    const p = this.pending.get(reqId)
    if (!p) return
    this.pending.delete(reqId)
    this.emit({ t: 'permission-resolved', reqId })
    switch (decision) {
      case 'allow':
        if (extra?.answers) {
          // AskUserQuestion: the answers go back inside the tool input.
          p.resolve({ behavior: 'allow', updatedInput: { ...p.input, answers: extra.answers } })
        } else if (extra?.mode) {
          // Approving a plan also leaves plan mode (like the CLI's "yes, auto-accept edits").
          this.permissionMode = extra.mode
          p.resolve({
            behavior: 'allow',
            updatedInput: p.input,
            updatedPermissions: [{ type: 'setMode', mode: extra.mode, destination: 'session' }]
          })
        } else {
          p.resolve({ behavior: 'allow', updatedInput: p.input })
        }
        break
      case 'allow-session':
        p.resolve({ behavior: 'allow', updatedInput: p.input, updatedPermissions: p.suggestions })
        break
      case 'explain':
        p.resolve({
          behavior: 'deny',
          message:
            'The user wants an explanation before approving. Explain briefly why this action is needed and what it will do, then ask again.'
        })
        break
      default: {
        const note = extra?.message?.trim()
        const message =
          p.toolName === 'ExitPlanMode'
            ? note
              ? `Revise the plan with these notes, then present it again with ExitPlanMode:\n${note}`
              : 'Keep planning; the user wants to revise the plan before approving.'
            : note
              ? `The user declined and said: ${note}`
              : 'The user denied this action.'
        p.resolve({ behavior: 'deny', message })
      }
    }
  }

  /** Current content of the file a Write would replace (null for a new file), for the diff view. */
  private async writeBefore(
    toolName: string,
    input: Record<string, unknown>
  ): Promise<string | null | undefined> {
    if (toolName !== 'Write' || typeof input.file_path !== 'string') return undefined
    const file = isAbsolute(input.file_path)
      ? input.file_path
      : resolvePath(this.cwd, input.file_path)
    try {
      if ((await stat(file)).size > MAX_DIFF_BYTES) return undefined
      return await readFile(file, 'utf8')
    } catch {
      return null
    }
  }

  /** Whether an auto-allowed tool may run without asking (file tools: only inside autoAllowWithin) */
  private autoAllowed(toolName: string, input: Record<string, unknown>): boolean {
    if (AVATAR_AUTO_TOOLS.includes(toolName)) return true
    if (!this.profile.autoAllow?.includes(toolName)) return false
    const key = PATH_INPUT[toolName]
    const within = this.profile.autoAllowWithin?.()
    if (!key || !within) return true
    const raw = typeof input[key] === 'string' && input[key] ? (input[key] as string) : this.cwd
    const target = resolvePath(this.cwd, raw.replace(/^~(?=\/|$)/, homedir()))
    return within.some((dir) => {
      const r = relative(resolvePath(dir), target)
      return r === '' || (!r.startsWith('..') && !isAbsolute(r))
    })
  }

  private canUseTool: CanUseTool = async (toolName, input, opts) => {
    if (this.autoAllowed(toolName, input)) return { behavior: 'allow', updatedInput: input }
    const before = await this.writeBefore(toolName, input)
    return new Promise<PermissionResult>((resolve) => {
      const reqId = randomUUID()
      this.pending.set(reqId, { toolName, input, suggestions: opts.suggestions, resolve })
      opts.signal.addEventListener('abort', () => {
        if (this.pending.delete(reqId)) {
          this.emit({ t: 'permission-resolved', reqId })
          resolve({ behavior: 'deny', message: 'Aborted' })
        }
      })
      this.emit({
        t: 'permission-request',
        reqId,
        toolName,
        input,
        title: opts.title,
        description: opts.description,
        reason: opts.decisionReason,
        defaultToNo: opts.defaultToNo,
        // Screenshots are asked for every time: no "allow for this session".
        noAlwaysAllow:
          toolName === SCREEN_TOOL ||
          !!this.profile.askEveryTime?.includes(toolName) ||
          opts.suppressAlwaysAllowRule ||
          !opts.suggestions?.length,
        before
      })
    })
  }

  private async pump(q: Query): Promise<void> {
    try {
      for await (const msg of q) {
        if (q !== this.q) break
        this.handle(msg)
      }
    } catch (err) {
      if (q === this.q) this.emit({ t: 'error', message: String((err as Error)?.message ?? err) })
    } finally {
      if (q === this.q) {
        this.q = null
        this.input = null
        this.busy = false
        this.emit({ t: 'busy', busy: false })
      }
    }
  }

  private handle(msg: SDKMessage): void {
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          this.sessionId = msg.session_id
          this.model = msg.model
          this.emit({
            t: 'init',
            sessionId: msg.session_id,
            model: msg.model,
            cwd: msg.cwd,
            permissionMode: msg.permissionMode
          })
        } else if (msg.subtype === 'compact_boundary') {
          void this.refreshContextUsage()
        } else if ((msg.subtype as string) === 'bridge_state' && this.remote) {
          const b = msg as unknown as { state?: string; detail?: string }
          if (b.state) this.emit({ t: 'remote', state: b.state, detail: b.detail })
        }
        break

      case 'stream_event': {
        if (msg.parent_tool_use_id) break
        const ev = msg.event
        if (ev.type === 'message_start') {
          this.streamMsgId = ev.message.id
        } else if (
          ev.type === 'content_block_start' &&
          ev.content_block.type === 'text' &&
          this.streamMsgId
        ) {
          const key = `${this.streamMsgId}:${ev.index}`
          const keys = this.pendingTextKeys.get(this.streamMsgId) ?? []
          keys.push(key)
          this.pendingTextKeys.set(this.streamMsgId, keys)
        } else if (
          ev.type === 'content_block_delta' &&
          ev.delta.type === 'text_delta' &&
          this.streamMsgId
        ) {
          this.emit({
            t: 'text-delta',
            blockKey: `${this.streamMsgId}:${ev.index}`,
            text: ev.delta.text
          })
        }
        break
      }

      case 'assistant': {
        if (!msg.parent_tool_use_id) this.lastChainUuid = msg.uuid
        const m = msg.message
        if (m.usage && m.model) this.turnCosts.set(m.id, costOf(m.model, m.usage))
        for (const block of m.content) {
          if (block.type === 'text' && !msg.parent_tool_use_id) {
            const key = this.pendingTextKeys.get(m.id)?.shift() ?? `${m.id}:${randomUUID()}`
            this.emit({ t: 'text', blockKey: key, text: block.text })
          } else if (block.type === 'tool_use') {
            const input = (block.input ?? {}) as Record<string, unknown>
            this.emit({
              t: 'tool-use',
              id: block.id,
              name: block.name,
              input,
              parentId: msg.parent_tool_use_id
            })
            if (block.name === 'TodoWrite' && Array.isArray(input.todos)) {
              this.emit({ t: 'todos', todos: input.todos as TodoItem[] })
            }
          }
        }
        break
      }

      case 'user': {
        if ('isReplay' in msg && msg.isReplay) {
          this.replayed(msg)
          break
        }
        if (!msg.parent_tool_use_id && msg.uuid) this.lastChainUuid = msg.uuid
        const content = msg.message.content
        if (typeof content === 'string') break
        for (const block of content) {
          if (block.type !== 'tool_result') continue
          this.emit({
            t: 'tool-result',
            toolUseId: block.tool_use_id,
            content: stringifyToolResult(block.content).slice(0, MAX_TOOL_RESULT_CHARS),
            ...imagesOf(block.content),
            isError: !!block.is_error
          })
        }
        break
      }

      case 'rate_limit_event': {
        const info = msg.rate_limit_info
        if (info.status === 'rejected') {
          const at = info.resetsAt ?? info.overageResetsAt
          this.emitLimitHit(
            info.rateLimitType === 'five_hour' || info.rateLimitType === 'seven_day'
              ? info.rateLimitType
              : 'other',
            at ? new Date(at * 1000).toISOString() : null
          )
        }
        if (info.utilization === undefined) break
        const w: LimitWindow = {
          utilization: normalizeUtil(info.utilization),
          resetsAt: info.resetsAt ? new Date(info.resetsAt * 1000).toISOString() : null
        }
        // One window per event; the other is null here and never clears a known value
        // (main/claude/limits.ts merges per window).
        if (info.rateLimitType === 'five_hour') this.emit({ t: 'limits', fiveHour: w, week: null })
        else if (info.rateLimitType === 'seven_day')
          this.emit({ t: 'limits', fiveHour: null, week: w })
        break
      }

      case 'result': {
        // Some CLIs only say it in the result text
        if (
          msg.is_error &&
          msg.subtype === 'success' &&
          /(hit|reached) your .*limit|usage limit reached/i.test(msg.result ?? '')
        )
          this.emitLimitHit('other', null)
        this.limitHit = false
        this.pendingTextKeys.clear()
        const interrupted = this.interrupting
        this.interrupting = false
        this.busy = false
        this.emit({
          t: 'result',
          isError: msg.is_error && !interrupted,
          interrupted,
          subtype: msg.subtype,
          text: msg.subtype === 'success' ? msg.result : '',
          costUsd: msg.total_cost_usd,
          durationMs: msg.duration_ms,
          numTurns: msg.num_turns,
          turnCostUsd:
            this.lastTotalCost === null
              ? [...this.turnCosts.values()].reduce((a, b) => a + b, 0)
              : Math.max(0, msg.total_cost_usd - this.lastTotalCost),
          tokens: {
            input: msg.usage.input_tokens,
            output: msg.usage.output_tokens,
            cache:
              (msg.usage.cache_read_input_tokens ?? 0) +
              (msg.usage.cache_creation_input_tokens ?? 0)
          },
          model: this.model
        })
        this.lastTotalCost = msg.total_cost_usd
        this.turnCosts.clear()
        this.emit({ t: 'busy', busy: false })
        void this.refreshContextUsage()
        break
      }
    }
  }

  private limitHit = false

  /**
   * An echoed user message. Ours are dropped; one typed elsewhere (the Claude app through Remote
   * Control) becomes a user event like a message typed here, and its turn runs as usual.
   */
  private replayed(msg: {
    uuid?: string
    isSynthetic?: boolean
    message: { content: unknown }
  }): void {
    if (msg.uuid && this.sentUuids.delete(msg.uuid)) return
    if (msg.isSynthetic || !this.remote) return
    const c = msg.message.content
    const text =
      typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c
              .filter((b): b is { type: 'text'; text: string } => b?.type === 'text')
              .map((b) => b.text)
              .join('\n')
          : ''
    // A finished background task's notice: not typed by anyone, but Claude answers it.
    const notice = text.trimStart().startsWith('<task-notification>')
    // Local commands run there (/model, /clear…) echo as caveats and stdout, with no turn after.
    if (!text.trim() || (isMetaText(text) && !notice)) return
    if (!notice) {
      this.emit({ t: 'user', text, uuid: msg.uuid, prevUuid: this.lastChainUuid, remote: true })
    }
    if (msg.uuid) this.lastChainUuid = msg.uuid
    if (!this.busy) {
      this.busy = true
      this.emit({ t: 'busy', busy: true })
    }
  }

  /** At most once per turn: the event and the result text can both report the same refusal. */
  private emitLimitHit(window: 'five_hour' | 'seven_day' | 'other', resetsAt: string | null): void {
    if (this.limitHit) return
    this.limitHit = true
    this.emit({ t: 'limit-hit', window, resetsAt })
  }

  private async refreshContextUsage(): Promise<void> {
    try {
      const u = await this.q?.getContextUsage({ detail: 'summary' })
      if (u) this.emit({ t: 'context', used: u.totalTokens, max: u.maxTokens })
    } catch {
      // Older CLIs may not support the control request; the meter just stays put.
    }
  }
}

/**
 * rate_limit_event's utilization is undocumented (the API's rate-limit headers are 0–1); guess
 * the scale. The usage poll (documented 0–100) follows every event and corrects it.
 */
function normalizeUtil(v: number): number {
  return v > 1.5 ? v / 100 : v
}
