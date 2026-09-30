import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, resolve as resolvePath } from 'node:path'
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
  LimitWindow,
  McpServerInfo,
  ModelOption,
  PermissionDecision,
  PermissionExtra,
  PermissionMode,
  SessionSummary,
  TodoItem
} from '../../shared/types'
import { listSkills } from '../extensions'
import { buildContent, summarize } from './attachments'
import { MAX_TOOL_RESULT_CHARS, stringifyToolResult, transcriptToEvents } from './history'

/** Larger files are not loaded for the permission diff. */
const MAX_DIFF_BYTES = 200_000

/** Push-based async iterable that feeds user turns into a streaming-input query(). */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private waiter: ((r: IteratorResult<SDKUserMessage>) => void) | null = null
  private closed = false

  push(content: SDKUserMessage['message']['content']): void {
    const msg: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null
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
  input: Record<string, unknown>
  suggestions?: PermissionUpdate[]
  resolve: (r: PermissionResult) => void
}

type Listener = (ev: ClaudeEvent) => void

/** How a session differs from the default project-work session (used for chat mode). */
export interface SessionProfile {
  /** Replaces claude.appendSystemPrompt; built fresh at every start */
  appendSystemPrompt?: () => string
  permissionMode?: PermissionMode
  /** false: the transcript is not saved (so it never shows in the sessions list) */
  persistSession?: boolean
  /** Poll plan usage limits; only one session needs to */
  trackUsage?: boolean
  /** Model and effort overrides (empty = the Claude Code settings) */
  model?: () => string
  effort?: () => EffortLevel | ''
}

/**
 * One long-lived Claude Code session driven through the Agent SDK in streaming-input mode.
 * Raw SDK messages are normalized into ClaudeEvent for the renderer and the narrator.
 */
export class ClaudeSession {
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
  /** total_cost_usd is cumulative per query(); remember it to get each turn's cost. */
  private lastTotalCost = 0
  private model = ''
  private capabilities: { models: ModelOption[]; commands: CommandInfo[] } | null = null
  sessionId: string | null = null
  private limits: { fiveHour: LimitWindow | null; week: LimitWindow | null } = {
    fiveHour: null,
    week: null
  }
  private usageTimer: ReturnType<typeof setInterval> | null = null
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

  async start(opts: { cwd: string; resume?: string }): Promise<void> {
    await this.stop()
    this.cwd = opts.cwd
    this.input = new InputQueue()
    this.lastTotalCost = 0
    const claude = this.settings().claude
    // Only narrow skills when the user disabled some; otherwise keep Claude Code's defaults.
    const disabled = this.settings().extensions.disabledSkills
    const skills = disabled.length
      ? listSkills(opts.cwd, disabled)
          .filter((s) => s.enabled)
          .map((s) => s.id)
      : undefined
    this.q = query({
      prompt: this.input,
      options: {
        cwd: opts.cwd,
        resume: opts.resume,
        includePartialMessages: true,
        permissionMode: this.permissionMode,
        canUseTool: this.canUseTool,
        settingSources: ['user', 'project', 'local'],
        model: this.profile.model?.() || claude.model || undefined,
        effort: this.profile.effort?.() || claude.effort || undefined,
        skills,
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append:
            (this.profile.appendSystemPrompt?.() ?? claude.appendSystemPrompt).trim() || undefined
        },
        persistSession: this.profile.persistSession ?? true,
        // The GUI has no answer form yet; Claude asks in plain text instead.
        disallowedTools: ['AskUserQuestion'],
        stderr: (data) => console.error('[claude]', data.trimEnd())
      }
    })
    void this.pump(this.q)
    // Control requests work before the first prompt, so the pickers fill in right away.
    // Skills and plugins can change between sessions, so refresh every start.
    void this.loadCapabilities(this.q)
    if (this.profile.trackUsage === false) return
    void this.refreshUsage()
    if (!this.usageTimer) this.usageTimer = setInterval(() => void this.refreshUsage(), 60_000)
  }

  /** Restart the live session in place (same conversation) so config changes take effect. */
  async restartInPlace(): Promise<void> {
    if (this.busy) throw new Error('Claude is working; wait for this turn to finish')
    await this.start({ cwd: this.cwd, resume: this.sessionId ?? undefined })
  }

  getLimits(): { fiveHour: LimitWindow | null; week: LimitWindow | null } {
    return this.limits
  }

  /** Plan usage windows (claude.ai subscriptions); hidden for API-key logins. */
  async refreshUsage(): Promise<void> {
    const q = this.q
    if (!q) return
    try {
      const u = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
        skipBehaviors: true
      })
      const win = (
        w?: { utilization: number | null; resets_at: string | null } | null
      ): LimitWindow | null =>
        w && w.utilization !== null
          ? { utilization: normalizeUtil(w.utilization), resetsAt: w.resets_at }
          : null
      this.limits = u.rate_limits_available
        ? { fiveHour: win(u.rate_limits?.five_hour), week: win(u.rate_limits?.seven_day) }
        : { fiveHour: null, week: null }
      this.emit({ t: 'limits', ...this.limits })
    } catch {
      // Experimental API; the meters simply stay as they are.
    }
  }

  async listMcp(): Promise<McpServerInfo[]> {
    if (!this.q) return []
    const list = await this.q.mcpServerStatus()
    return list.map((m) => ({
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

  async setPluginEnabled(
    id: string,
    enabled: boolean,
    all: Record<string, boolean>
  ): Promise<void> {
    if (!this.q) return
    await this.q.updateSettings('userSettings', { enabledPlugins: { ...all, [id]: enabled } })
    await this.q.reloadPlugins()
  }

  async stop(): Promise<void> {
    for (const [reqId, p] of this.pending) {
      p.resolve({ behavior: 'deny', message: 'Session closed', interrupt: true })
      this.emit({ t: 'permission-resolved', reqId })
    }
    this.pending.clear()
    this.input?.close()
    this.q?.close()
    this.q = null
    this.input = null
  }

  async send(text: string, attachments: Attachment[] = []): Promise<void> {
    if (!this.q) await this.start({ cwd: this.cwd })
    this.busy = true
    this.emit({
      t: 'user',
      text,
      attachments: attachments.length ? summarize(attachments) : undefined
    })
    this.emit({ t: 'busy', busy: true })
    this.input!.push(attachments.length ? buildContent(text, attachments) : text)
  }

  /** Switch model now (live query) and for future sessions (caller persists the setting). */
  async setModel(model: string): Promise<void> {
    await this.q?.setModel(model || undefined)
    if (model) this.model = model
  }

  async setEffort(effort: EffortLevel | ''): Promise<void> {
    await this.q?.applyFlagSettings({ effortLevel: effort || null })
  }

  /** Close the live session, replay a stored transcript into the log, then resume it. */
  async open(id: string, cwd: string): Promise<void> {
    await this.stop()
    // Some stored sessions lack a cwd; the SDK then searches every project for the id.
    const messages = await getSessionMessages(id, cwd ? { dir: cwd } : undefined)
    const dir = cwd || this.cwd
    this.emit({ t: 'history', sessionId: id, cwd: dir, events: transcriptToEvents(messages) })
    await this.start({ cwd: dir, resume: id })
  }

  async listSessions(): Promise<SessionSummary[]> {
    const all = await listSessions({ limit: 500 })
    return all.map((s) => ({
      id: s.sessionId,
      title: (s.customTitle || s.summary || s.firstPrompt || '(untitled)').trim(),
      cwd: s.cwd ?? '',
      lastModified: s.lastModified,
      gitBranch: s.gitBranch
    }))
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
    this.permissionMode = mode
    await this.q?.setPermissionMode(mode)
  }

  respondPermission(reqId: string, decision: PermissionDecision, extra?: PermissionExtra): void {
    const p = this.pending.get(reqId)
    if (!p) return
    this.pending.delete(reqId)
    this.emit({ t: 'permission-resolved', reqId })
    switch (decision) {
      case 'allow':
        if (extra?.mode) {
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
      default:
        p.resolve({
          behavior: 'deny',
          message: extra?.message?.trim()
            ? `The user declined and said: ${extra.message.trim()}`
            : 'The user denied this action.'
        })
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

  private canUseTool: CanUseTool = async (toolName, input, opts) => {
    const before = await this.writeBefore(toolName, input)
    return new Promise<PermissionResult>((resolve) => {
      const reqId = randomUUID()
      this.pending.set(reqId, { input, suggestions: opts.suggestions, resolve })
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
        noAlwaysAllow: opts.suppressAlwaysAllowRule || !opts.suggestions?.length,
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
        const m = msg.message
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
        const content = msg.message.content
        if (typeof content === 'string') break
        for (const block of content) {
          if (block.type !== 'tool_result') continue
          this.emit({
            t: 'tool-result',
            toolUseId: block.tool_use_id,
            content: stringifyToolResult(block.content).slice(0, MAX_TOOL_RESULT_CHARS),
            isError: !!block.is_error
          })
        }
        break
      }

      case 'rate_limit_event': {
        const info = msg.rate_limit_info
        if (info.utilization === undefined) break
        const w: LimitWindow = {
          utilization: normalizeUtil(info.utilization),
          resetsAt: info.resetsAt ? new Date(info.resetsAt * 1000).toISOString() : null
        }
        if (info.rateLimitType === 'five_hour') this.limits = { ...this.limits, fiveHour: w }
        else if (info.rateLimitType === 'seven_day') this.limits = { ...this.limits, week: w }
        else break
        this.emit({ t: 'limits', ...this.limits })
        break
      }

      case 'result': {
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
          turnCostUsd: Math.max(0, msg.total_cost_usd - this.lastTotalCost),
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
        this.emit({ t: 'busy', busy: false })
        void this.refreshContextUsage()
        void this.refreshUsage()
        break
      }
    }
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

/** The API reports utilization either as 0–1 or as a percentage; normalize to 0–1. */
function normalizeUtil(v: number): number {
  return v > 1.5 ? v / 100 : v
}
