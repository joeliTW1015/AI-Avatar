import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  AskQuestion,
  Attachment,
  AttachmentSummary,
  ClaudeEvent,
  CommandInfo,
  EffortLevel,
  Limits,
  LimitWindow,
  ModelOption,
  PermissionDecision,
  PermissionExtra,
  PermissionMode,
  TodoItem
} from '../../shared/types'
import { stripHandoff } from './handoff'
import { claudeOnly, type Backend } from './types'

/** Coding agents driven over ACP (Agent Client Protocol: JSON-RPC 2.0, one message per line) */
export type AcpAgent = 'agy' | 'omp' | 'opencode'

export interface AcpOptions {
  agent: AcpAgent
  /** Program and arguments that start the ACP server */
  command: string
  args: string[]
  /** Extra instructions appended to the agent's own system prompt (her persona, the tutor…) */
  appendSystemPrompt: () => string
  /** This session's model / thinking level ('' = the agent's default) */
  model: () => string
  effort: () => EffortLevel | ''
  /** Permission mode to start in */
  permissionMode: () => PermissionMode
  /** Extra folders the agent may read (study: the studied folder) */
  addDirs?: () => string[]
  /** The model in use changed (after start / setModel); null when the session stops */
  onModel?: (modelId: string | null) => void
  /** Antigravity Remote Control daemon state discovered on start / changed */
  onRemote?: (on: boolean) => void
  /**
   * The page's turns from other engines (handoff.ts): `prior` is shown above this agent's own
   * replay, `after` below it (turns on other engines since this agent's last one), `brief` goes
   * in front of the next message. `fresh`: a new conversation was started.
   */
  handoff?: (
    fresh: boolean
  ) => Promise<{ prior: ClaudeEvent[]; after: ClaudeEvent[]; brief: string } | null>
}

type Listener = (ev: ClaudeEvent) => void

interface RpcError {
  code: number
  message: string
}

interface ToolCall {
  toolCallId: string
  name?: string
  title?: string
  kind?: string
  status?: string
  args?: Record<string, unknown>
  rawInput?: Record<string, unknown>
  rawOutput?: unknown
  content?: {
    type: string
    path?: string
    oldText?: string | null
    newText?: string
    content?: { type: string; text?: string }
  }[]
  locations?: { path: string; line?: number }[]
}

interface ConfigOption {
  id: string
  category?: string
  currentValue?: string
  options?: { value: string; name: string; description?: string }[]
}

/** The app's permission modes → ACP mode ids (agy: default / accept-edits / auto / plan) */
const MODE_IDS: Record<PermissionMode, string[]> = {
  default: ['default', 'ask', 'request-review', 'build'],
  acceptEdits: ['accept-edits', 'acceptEdits', 'edit'],
  plan: ['plan'],
  auto: ['auto'],
  bypassPermissions: ['bypassPermissions', 'yolo']
} as Record<PermissionMode, string[]>

const EFFORT_VALUES: Record<EffortLevel, string[]> = {
  low: ['low', 'minimal'],
  medium: ['medium'],
  high: ['high'],
  xhigh: ['xhigh', 'extra'],
  max: ['max']
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** ACP mode id → the app's PermissionMode (null when unknown). */
function acpModeToPermission(modeId: string): PermissionMode | null {
  const lower = modeId.toLowerCase()
  for (const [mode, ids] of Object.entries(MODE_IDS) as [PermissionMode, string[]][]) {
    if (ids.some((id) => id.toLowerCase() === lower)) return mode
  }
  return null
}

/** True when an ACP tool call is Antigravity's interactive ask_question tool. */
function isAskQuestionTool(tc: ToolCall): boolean {
  return tc.name === 'ask_question' || /^run\s+ask_question$/i.test(tc.title ?? '')
}

/** Normalize Antigravity's ask_question args into Claude's AskUserQuestion shape. */
function normalizeAskQuestions(raw: Record<string, unknown>): AskQuestion[] {
  if (!Array.isArray(raw.questions)) return []
  return raw.questions
    .filter((q): q is Record<string, unknown> => !!q && typeof q === 'object')
    .map((q) => ({
      question: str(q.question),
      header: typeof q.header === 'string' ? q.header : undefined,
      multiSelect: q.is_multi_select === true || q.multiSelect === true,
      options: Array.isArray(q.options)
        ? q.options
            .map((o) => {
              if (typeof o === 'string') return { label: o }
              if (o && typeof o === 'object') {
                const rec = o as Record<string, unknown>
                return {
                  label: str(rec.label),
                  description: typeof rec.description === 'string' ? rec.description : undefined
                }
              }
              return { label: '' }
            })
            .filter((o) => !!o.label)
        : []
    }))
    .filter((q) => !!q.question)
}

/**
 * agy lists every model once per thinking level (`gemini-4-carbon-high`, …) next to the plain
 * ids its Model option uses: which levels each plain model has. Orchestrator models have none.
 */
export function modelVariants(ids: string[], bases: string[]): Map<string, EffortLevel[]> {
  const out = new Map<string, EffortLevel[]>()
  const order = Object.keys(EFFORT_VALUES) as EffortLevel[]
  for (const id of ids) {
    const m = /^(.+)-([a-z]+)$/.exec(id)
    if (!m || !bases.includes(m[1])) continue
    const level = order.find((e) => EFFORT_VALUES[e].includes(m[2]))
    if (!level) continue
    const list = out.get(m[1]) ?? []
    if (!list.includes(level)) list.push(level)
    out.set(m[1], list)
  }
  for (const [k, v] of out)
    out.set(
      k,
      order.filter((e) => v.includes(e))
    )
  return out
}

/**
 * ACP tool calls → the tool names and inputs the app already shows (Bash, Edit, Write, Read,
 * Grep, WebFetch…), so the log, the permission dial, diffs, voice approvals and the narrator's
 * canned lines work unchanged. Unknown kinds keep the agent's own title.
 */
export function mapTool(tc: ToolCall): { name: string; input: Record<string, unknown> } {
  const raw: Record<string, unknown> = { ...(tc.rawInput ?? {}), ...(tc.args ?? {}) }
  if (isAskQuestionTool(tc)) {
    return { name: 'AskUserQuestion', input: { questions: normalizeAskQuestions(raw) } }
  }
  const pick = (...keys: string[]): string => {
    for (const k of keys) if (str(raw[k])) return str(raw[k])
    return ''
  }
  const path =
    tc.locations?.[0]?.path || pick('file_path', 'path', 'TargetFile', 'AbsolutePath', 'filePath')
  const diff = tc.content?.find((c) => c.type === 'diff')
  if (diff?.path) {
    if (diff.oldText === null || diff.oldText === undefined)
      return { name: 'Write', input: { file_path: diff.path, content: diff.newText ?? '' } }
    return {
      name: 'Edit',
      input: { file_path: diff.path, old_string: diff.oldText, new_string: diff.newText ?? '' }
    }
  }
  const title = tc.title ?? ''
  switch (tc.kind) {
    case 'execute':
      return {
        name: 'Bash',
        input: {
          command: pick('command', 'CommandLine', 'cmd') || title,
          description: title
        }
      }
    case 'read':
      return { name: 'Read', input: { file_path: path || title } }
    case 'edit':
      return { name: 'Edit', input: { file_path: path || title, ...raw } }
    case 'delete':
      return { name: 'Bash', input: { command: `rm ${path || title}`, description: title } }
    case 'move':
      return { name: 'Bash', input: { command: title, description: title } }
    case 'search':
      return { name: 'Grep', input: { pattern: pick('pattern', 'query', 'Query') || title, path } }
    case 'fetch':
      return { name: 'WebFetch', input: { url: pick('url', 'Url') || title } }
    default: {
      // MCP tools usually come titled with their name (e.g. "avatar/music_play").
      const mcp = /^(?:mcp__)?([\w-]+)(?:__|\/)([\w-]+)$/.exec(title)
      return mcp
        ? { name: `mcp__${mcp[1]}__${mcp[2]}`, input: raw }
        : { name: title || tc.kind || 'Tool', input: raw }
    }
  }
}

function contentText(tc: ToolCall): string {
  const parts: string[] = []
  for (const c of tc.content ?? []) {
    if (c.type === 'content' && c.content?.type === 'text' && c.content.text)
      parts.push(c.content.text)
    else if (c.type === 'diff' && c.path) parts.push(`Edited ${c.path}`)
  }
  if (!parts.length && tc.rawOutput !== undefined)
    parts.push(typeof tc.rawOutput === 'string' ? tc.rawOutput : JSON.stringify(tc.rawOutput))
  return parts.join('\n')
}

interface PendingPermission {
  resolve: (optionId: string | null) => void
  options: { optionId: string; kind: string }[]
}

/**
 * A work or study page run by another coding agent through its ACP server: Antigravity
 * (`agy acp`, the user's own Google login — the app only starts the unmodified CLI), oh-my-pi
 * (`omp acp`, local models) or OpenCode (`opencode acp`). Emits the same events as
 * ClaudeSession; permission requests go through the same dial.
 */
export class AcpSession implements Backend {
  readonly kind = 'acp' as const
  sessionId: string | null = null
  cwd = process.cwd()
  private proc: ChildProcessWithoutNullStreams | null = null
  private buf = ''
  private nextId = 0
  private calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private listeners = new Set<Listener>()
  private pending = new Map<string, PendingPermission>()
  /** Number of in-flight session/prompt turns (>1 during mid-turn steering on agy) */
  private activeTurns = 0
  /** Start time of the current active turn chain (preserved across mid-turn steering) */
  private turnStartedAt = 0
  /** Process generation counter so stale in-flight turns don't emit after stop()/exit */
  private gen = 0
  /** Messages queued while busy on agents that do not support concurrent session/prompt */
  private queue: { text: string; attachments: Attachment[]; echo: boolean }[] = []
  /** Plan artifact written with RequestFeedback=true during the current turn (agy) */
  private pendingPlan: { path: string; content: string } | null = null
  /** Synthetic ExitPlanMode permission request waiting on PlanReview (agy) */
  private planReviewReqId: string | null = null
  /** Questions raised by ask_question during the current turn (agy) */
  private pendingAsk: { toolCallId: string; questions: AskQuestion[] } | null = null
  /** Synthetic AskUserQuestion permission request waiting on AskQuestion (agy) */
  private askReqId: string | null = null
  /** Auto-approve all ACP permission requests (used for Bypass mode on agents without a native yolo mode) */
  private bypass = false
  private loading = false
  private replay: ClaudeEvent[] = []
  private textKey: string | null = null
  private text = ''
  private userText = ''
  /** Turns from other engines this agent hasn't seen yet, sent with the next message */
  private brief = ''
  private lastText = ''
  private tools = new Map<string, { name: string; done: boolean }>()
  private config: ConfigOption[] = []
  /** The agent's own default model id (restored when the user picks "Default") */
  private defaultModelId = ''
  /** Thinking levels each model offers, from agy's model variants (gemini-4-neon-xhigh…) */
  private variants = new Map<string, EffortLevel[]>()
  private modes: string[] = []
  private commands: CommandInfo[] = []
  private capabilities: { models: ModelOption[]; commands: CommandInfo[] } | null = null
  private canLoad = false
  private stderrTail = ''

  constructor(private o: AcpOptions) {}

  /* ----- events ----- */

  on(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(ev: ClaudeEvent): void {
    if (this.loading) {
      // session/load replays the conversation: collect it into one history event.
      if (ev.t === 'user' || ev.t === 'text' || ev.t === 'tool-use' || ev.t === 'tool-result')
        this.replay.push(ev)
      return
    }
    for (const fn of this.listeners) fn(ev)
  }

  get running(): boolean {
    return this.proc !== null && this.sessionId !== null
  }

  get working(): boolean {
    return this.activeTurns > 0
  }

  readonly outdated = false

  hasPending(reqId: string): boolean {
    return this.pending.has(reqId) || this.planReviewReqId === reqId || this.askReqId === reqId
  }

  private clearInteractive(): void {
    for (const reqId of [this.planReviewReqId, this.askReqId]) {
      if (reqId) this.emit({ t: 'permission-resolved', reqId })
    }
    this.planReviewReqId = null
    this.askReqId = null
  }

  /** Capture Antigravity's interactive ask_question calls so they open the AskQuestion modal. */
  private trackAskQuestion(tc: ToolCall): void {
    if (this.loading || !isAskQuestionTool(tc)) return
    // When the user answers, the previous turn's ask_question emits a "completed" update; ignore it.
    if (tc.status === 'completed' || tc.status === 'failed') {
      if (this.pendingAsk?.toolCallId === tc.toolCallId) this.pendingAsk = null
      return
    }
    const raw: Record<string, unknown> = { ...(tc.rawInput ?? {}), ...(tc.args ?? {}) }
    const questions = normalizeAskQuestions(raw)
    if (questions.length) this.pendingAsk = { toolCallId: tc.toolCallId, questions }
  }

  /** Detect Antigravity plan artifacts written with RequestFeedback=true or brain/*plan*.md. */
  private trackPlanArtifact(tc: ToolCall): void {
    if (this.loading || this.o.agent !== 'agy') return
    const raw: Record<string, unknown> = { ...(tc.rawInput ?? {}), ...(tc.args ?? {}) }
    const meta = raw.ArtifactMetadata as
      { RequestFeedback?: boolean; UserFacing?: boolean } | undefined
    const diff = tc.content?.find((c) => c.type === 'diff')
    const path =
      str(raw.Path) ||
      str(raw.file_path) ||
      str(raw.path) ||
      tc.locations?.[0]?.path ||
      diff?.path ||
      ''
    const isPlanFile = /[/\\]brain[/\\][^/\\]+[/\\][^/\\]*plan[^/\\]*\.md$/i.test(path)
    if (!meta?.RequestFeedback && !isPlanFile) return
    const content = str(raw.Content) || diff?.newText || ''
    if (path || content) this.pendingPlan = { path, content }
  }

  /** Fallback: check if a brain/*plan*.md file was created/updated during this turn. */
  private findFreshPlan(turnStart: number): void {
    if (this.o.agent !== 'agy' || this.pendingPlan) return
    const candidates: string[] = []
    const planLink = /file:\/\/(\/[^\s)\]]+brain\/[^/\s)\]]+\/[^/\s)\]]*plan[^/\s)\]]*\.md)/gi
    for (const m of this.lastText.matchAll(planLink)) {
      candidates.push(decodeURIComponent(m[1]))
    }
    if (this.sessionId) {
      candidates.push(
        join(
          homedir(),
          '.gemini',
          'antigravity-cli',
          'brain',
          this.sessionId,
          'implementation_plan.md'
        )
      )
    }
    for (const path of candidates) {
      try {
        const st = statSync(path)
        if (st.mtimeMs >= turnStart - 2000 && st.size > 0) {
          this.pendingPlan = { path, content: '' }
          return
        }
      } catch {
        /* file does not exist */
      }
    }
  }

  /* ----- JSON-RPC ----- */

  private write(msg: Record<string, unknown>): void {
    this.proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  }

  private request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (!this.proc) return Promise.reject(new Error(`${this.o.agent} is not running`))
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.write({ id, method, params })
    })
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.write({ method, params })
  }

  private onLine(line: string): void {
    let m: {
      id?: number | string
      method?: string
      params?: Record<string, unknown>
      result?: unknown
      error?: RpcError
    }
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    if (m.method && m.id !== undefined) void this.onRequest(m.id, m.method, m.params ?? {})
    else if (m.method) this.onNotification(m.method, m.params ?? {})
    else if (typeof m.id === 'number') {
      const c = this.calls.get(m.id)
      if (!c) return
      this.calls.delete(m.id)
      if (m.error) c.reject(Object.assign(new Error(m.error.message), { code: m.error.code }))
      else c.resolve(m.result)
    }
  }

  /** Requests from the agent: permissions (we offer no fs / terminal capabilities). */
  private async onRequest(
    id: number | string,
    method: string,
    params: Record<string, unknown>
  ): Promise<void> {
    if (method === 'session/request_permission') {
      const tc = (params.toolCall ?? {}) as ToolCall
      const options = (params.options ?? []) as { optionId: string; kind: string; name?: string }[]
      if (this.bypass) {
        const allow =
          options.find((o) => o.kind === 'allow_once')?.optionId ??
          options.find((o) => o.kind === 'allow_always')?.optionId ??
          options[0]?.optionId ??
          null
        this.write({
          id,
          result: {
            outcome: allow ? { outcome: 'selected', optionId: allow } : { outcome: 'cancelled' }
          }
        })
        return
      }
      const { name, input } = mapTool(tc)
      const reqId = randomUUID()
      const optionId = await new Promise<string | null>((resolve) => {
        this.pending.set(reqId, { resolve, options })
        this.emit({
          t: 'permission-request',
          reqId,
          toolName: name,
          input,
          ...(tc.title ? { title: tc.title } : {}),
          ...(options.some((o) => o.kind === 'allow_always') ? {} : { noAlwaysAllow: true })
        })
      })
      this.write({
        id,
        result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } }
      })
      return
    }
    this.write({ id, error: { code: -32601, message: `Method not supported: ${method}` } })
  }

  private flushText(): void {
    if (!this.textKey) return
    const text = this.text.trim()
    if (text) {
      this.emit({ t: 'text', blockKey: this.textKey, text })
      this.lastText = text
    }
    this.textKey = null
    this.text = ''
  }

  /** A replayed user message arrives in chunks; emit it whole, without a hand-off in front. */
  private flushUser(): void {
    const text = stripHandoff(this.userText).trim()
    this.userText = ''
    if (text) this.emit({ t: 'user', text })
  }

  private onNotification(method: string, params: Record<string, unknown>): void {
    if (method !== 'session/update') return
    const u = (params.update ?? {}) as Record<string, unknown> & { sessionUpdate?: string }
    if (u.sessionUpdate !== 'user_message_chunk' && this.userText) this.flushUser()
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const c = u.content as { type?: string; text?: string } | undefined
        if (c?.type !== 'text' || !c.text) return
        if (!this.textKey) this.textKey = randomUUID()
        this.text += c.text
        if (!this.loading) this.emit({ t: 'text-delta', blockKey: this.textKey, text: c.text })
        return
      }
      case 'user_message_chunk': {
        const c = u.content as { type?: string; text?: string } | undefined
        if (c?.type === 'text' && c.text) {
          this.flushText()
          this.userText += c.text
        }
        return
      }
      case 'tool_call': {
        this.flushText()
        const tc = u as unknown as ToolCall
        this.trackAskQuestion(tc)
        this.trackPlanArtifact(tc)
        const { name, input } = mapTool(tc)
        this.tools.set(tc.toolCallId, { name, done: false })
        this.emit({ t: 'tool-use', id: tc.toolCallId, name, input, parentId: null })
        if (tc.status === 'completed' || tc.status === 'failed') this.toolDone(tc)
        return
      }
      case 'tool_call_update': {
        const tc = u as unknown as ToolCall
        this.trackAskQuestion(tc)
        this.trackPlanArtifact(tc)
        if (tc.status === 'completed' || tc.status === 'failed') this.toolDone(tc)
        return
      }
      case 'plan': {
        const entries = (u.entries ?? []) as { content: string; status?: string }[]
        const todos: TodoItem[] = entries.map((e) => ({
          content: e.content,
          status:
            e.status === 'completed'
              ? 'completed'
              : e.status === 'in_progress'
                ? 'in_progress'
                : 'pending'
        }))
        this.emit({ t: 'todos', todos })
        return
      }
      case 'available_commands_update': {
        const cmds = (u.availableCommands ?? []) as {
          name: string
          description?: string
          input?: { hint?: string }
        }[]
        this.commands = cmds.map((c) => ({
          name: c.name,
          description: c.description ?? '',
          argumentHint: c.input?.hint ?? ''
        }))
        this.publishCapabilities()
        return
      }
      case 'usage_update': {
        const used = Number(u.used)
        const size = Number(u.size)
        if (Number.isFinite(used) && size > 0) this.emit({ t: 'context', used, max: size })
        return
      }
      case 'current_mode_update': {
        const modeId = str(u.currentModeId)
        const mapped = modeId ? acpModeToPermission(modeId) : null
        if (mapped && !this.loading) {
          // Keep Bypass active when the agent echoes the underlying mode we switched it to.
          if (this.bypass && mapped !== 'plan' && mapped !== 'bypassPermissions') return
          if (mapped === 'plan') this.bypass = false
          this.emit({ t: 'mode', mode: mapped })
        }
        return
      }
      case 'config_option_update':
      case 'config_options_update': {
        const opts = (u.configOptions ?? u.options) as ConfigOption[] | undefined
        if (Array.isArray(opts)) {
          this.config = opts
          this.publishCapabilities()
        }
        return
      }
    }
  }

  private toolDone(tc: ToolCall): void {
    const t = this.tools.get(tc.toolCallId)
    if (!t || t.done) return
    t.done = true
    this.emit({
      t: 'tool-result',
      toolUseId: tc.toolCallId,
      content: contentText(tc).slice(0, 4000),
      isError: tc.status === 'failed'
    })
  }

  /* ----- lifecycle ----- */

  private spawnAgent(): void {
    const env = { ...process.env }
    // agy would bill an API key instead of the user's own Google login.
    if (this.o.agent === 'agy') delete env.GEMINI_API_KEY
    const proc = spawn(this.o.command, this.o.args, {
      cwd: this.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.gen++
    this.proc = proc
    this.buf = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (d: string) => {
      this.buf += d
      let i: number
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim()
        this.buf = this.buf.slice(i + 1)
        if (line) this.onLine(line)
      }
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (d: string) => {
      this.stderrTail = (this.stderrTail + d).slice(-2000)
    })
    const ended = (why: string): void => {
      if (this.proc !== proc) return
      this.gen++
      this.proc = null
      this.sessionId = null
      for (const c of this.calls.values()) c.reject(new Error(`${this.o.agent} stopped (${why})`))
      this.calls.clear()
      for (const p of this.pending.values()) p.resolve(null)
      this.pending.clear()
      this.clearInteractive()
      this.pendingPlan = null
      this.pendingAsk = null
      this.queue = []
      this.textKey = null
      this.text = ''
      if (this.activeTurns > 0) {
        this.activeTurns = 0
        this.emit({
          t: 'error',
          message: `${this.o.agent} stopped: ${this.stderrTail.trim().split('\n').pop() ?? why}`
        })
        this.emit({ t: 'busy', busy: false })
      }
    }
    proc.on('exit', (code) => ended(`exit ${code}`))
    proc.on('error', (err) => {
      this.emit({ t: 'error', message: `Could not start ${this.o.command}: ${err.message}` })
      ended(err.message)
    })
  }

  async start(opts: { cwd: string; resume?: string; forkAt?: string }): Promise<void> {
    await this.stop()
    this.cwd = opts.cwd
    this.spawnAgent()
    const init = await this.request<{
      agentCapabilities?: { loadSession?: boolean }
    }>('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
    })
    this.canLoad = !!init.agentCapabilities?.loadSession
    const append = this.o.appendSystemPrompt().trim()
    const base = {
      cwd: this.cwd,
      mcpServers: [],
      ...(this.o.addDirs?.().length ? { additionalDirectories: this.o.addDirs() } : {}),
      // agy advertises _meta.antigravity.systemPrompt.append; others ignore unknown _meta.
      ...(append
        ? { _meta: { systemPrompt: { append }, antigravity: { systemPrompt: { append } } } }
        : {})
    }
    type SessionResult = {
      sessionId?: string
      configOptions?: ConfigOption[]
      modes?: { availableModes?: { id: string }[] }
      models?: { availableModels?: { modelId: string }[] }
    }
    let res: SessionResult | null = null
    if (opts.resume && this.canLoad) {
      this.loading = true
      this.replay = []
      try {
        res = await this.request<SessionResult>('session/load', { ...base, sessionId: opts.resume })
        res = { ...res, sessionId: opts.resume }
      } catch (err) {
        console.error(
          `[acp:${this.o.agent}] resume failed, starting fresh:`,
          (err as Error).message
        )
        res = null
      } finally {
        this.flushUser()
        this.flushText()
        this.loading = false
      }
    }
    const fresh = !res
    const replay = res ? this.replay : []
    this.replay = []
    if (!res) res = await this.request<SessionResult>('session/new', base)
    // Turns that ran on other engines: shown above this agent's own, the missed ones sent along.
    const handoff = await this.o.handoff?.(fresh).catch((err) => {
      console.error(`[acp:${this.o.agent}] hand-off:`, (err as Error).message)
      return null
    })
    this.brief = handoff?.brief ?? ''
    const events = [...(handoff?.prior ?? []), ...replay, ...(handoff?.after ?? [])]
    if (events.length)
      this.emit({ t: 'history', sessionId: res.sessionId ?? '', cwd: this.cwd, events })
    this.sessionId = res.sessionId ?? null
    this.config = res.configOptions ?? []
    this.modes = res.modes?.availableModes?.map((m) => m.id) ?? []
    const rawDefault = this.option('model')?.currentValue ?? ''
    const allowedModels = this.modelOptions()
    this.defaultModelId = allowedModels.some((o) => o.value === rawDefault)
      ? rawDefault
      : (allowedModels[0]?.value ?? rawDefault)
    this.variants = modelVariants(
      res.models?.availableModels?.map((m) => m.modelId) ?? [],
      this.option('model')?.options?.map((o) => o.value) ?? []
    )
    this.bypass = this.o.permissionMode() === 'bypassPermissions'
    this.emit({
      t: 'init',
      sessionId: this.sessionId ?? '',
      model: this.currentModel(),
      cwd: this.cwd,
      permissionMode: this.o.permissionMode()
    })
    // Apply this page's own choices (or move OpenCode off a paid default onto a free model).
    const model = this.o.model()
    if (model) await this.setModel(model).catch(() => undefined)
    else if (
      this.o.agent === 'opencode' &&
      this.defaultModelId &&
      this.defaultModelId !== rawDefault
    )
      await this.setModel(this.defaultModelId).catch(() => undefined)
    const effort = this.o.effort()
    if (effort) await this.setEffort(effort).catch(() => undefined)
    await this.setPermissionMode(this.o.permissionMode()).catch(() => undefined)
    this.publishCapabilities()
    this.o.onModel?.(this.option('model')?.currentValue ?? null)
    if (this.o.agent === 'agy') void this.syncRemoteStatus()
  }

  async open(id: string, cwd: string): Promise<void> {
    await this.start({ cwd, resume: id })
  }

  async restartInPlace(): Promise<void> {
    await this.start({ cwd: this.cwd, resume: this.sessionId ?? undefined })
  }

  async stop(): Promise<void> {
    const proc = this.proc
    if (!proc) return
    await this.interrupt()
    this.gen++
    this.proc = null
    this.sessionId = null
    for (const c of this.calls.values()) c.reject(new Error(`${this.o.agent} stopped`))
    this.calls.clear()
    for (const p of this.pending.values()) p.resolve(null)
    this.pending.clear()
    this.clearInteractive()
    this.pendingPlan = null
    this.pendingAsk = null
    this.queue = []
    this.textKey = null
    this.text = ''
    if (this.activeTurns > 0) {
      this.activeTurns = 0
      this.emit({ t: 'busy', busy: false })
    }
    proc.kill()
    this.o.onModel?.(null)
  }

  async dispose(): Promise<void> {
    await this.stop()
    this.listeners.clear()
  }

  /* ----- models, effort, modes ----- */

  private option(category: string): ConfigOption | undefined {
    return this.config.find((c) => c.category === category || c.id === category)
  }

  private currentModel(): string {
    const m = this.option('model')
    return (
      m?.options?.find((o) => o.value === m.currentValue)?.name ?? m?.currentValue ?? this.o.agent
    )
  }

  private modelOptions(): { value: string; name: string; description?: string }[] {
    const options = this.option('model')?.options ?? []
    // Without an account OpenCode only serves its free models; the paid ones would just fail.
    return this.o.agent === 'opencode'
      ? options.filter((o) => !o.value.startsWith('opencode/') || o.value.endsWith('-free'))
      : options
  }

  private publishCapabilities(): void {
    const model = this.option('model')
    const thought = this.option('thought_level')
    // The session's thinking levels belong to the model it runs now.
    const efforts = (Object.keys(EFFORT_VALUES) as EffortLevel[]).filter((e) =>
      thought?.options?.some((o) => EFFORT_VALUES[e].includes(o.value.toLowerCase()))
    )
    const options = this.modelOptions()
    this.capabilities = {
      models: options.map((o) => {
        const current = o.value === model?.currentValue
        return {
          value: o.value,
          displayName: o.name,
          description: o.description ?? '',
          // agy lists each model's variants; others only tell the current model's levels.
          efforts: this.variants.size ? (this.variants.get(o.value) ?? []) : current ? efforts : [],
          ...(current ? { current: true } : {}),
          ...(/orchestrator/i.test(o.value) ? { group: 'Orchestrator' } : {})
        }
      }),
      commands: this.commands
    }
    this.emit({ t: 'capabilities', ...this.capabilities })
  }

  getCapabilities(): { models: ModelOption[]; commands: CommandInfo[] } | null {
    return this.capabilities
  }

  private async setOption(category: string, value: string): Promise<void> {
    const opt = this.option(category)
    if (!opt || !this.sessionId) return
    const res = await this.request<{ configOptions?: ConfigOption[] }>(
      'session/set_config_option',
      {
        sessionId: this.sessionId,
        configId: opt.id,
        value
      }
    )
    if (res?.configOptions) this.config = res.configOptions
    else opt.currentValue = value
    this.publishCapabilities()
    if (category === 'model') this.o.onModel?.(this.option('model')?.currentValue ?? value)
  }

  async setModel(model: string): Promise<void> {
    const value = model || this.defaultModelId || this.modelOptions()[0]?.value
    if (value) await this.setOption('model', value)
  }

  async setEffort(effort: EffortLevel | ''): Promise<void> {
    const opt = this.option('thought_level')
    if (!opt || !effort) return
    // A level the model lacks becomes the nearest lower one it has (XHigh on Carbon → High).
    const order = Object.keys(EFFORT_VALUES) as EffortLevel[]
    const have = (e: EffortLevel): string | undefined =>
      opt.options?.find((o) => EFFORT_VALUES[e].includes(o.value.toLowerCase()))?.value
    const current = this.option('model')?.currentValue ?? ''
    const allowed = this.variants.size ? (this.variants.get(current) ?? []) : order
    if (this.variants.size && !allowed.length) return // Orchestrator: no thinking levels
    for (let i = order.indexOf(effort); i >= 0; i--) {
      const value = allowed.includes(order[i]) ? have(order[i]) : undefined
      if (value) {
        await this.setOption('thought_level', value)
        return
      }
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.bypass = mode === 'bypassPermissions'
    if (this.bypass) {
      // Auto-approve any permission dials already waiting on this page.
      for (const [reqId, p] of this.pending) {
        const allow =
          p.options.find((o) => o.kind === 'allow_once')?.optionId ??
          p.options.find((o) => o.kind === 'allow_always')?.optionId ??
          p.options[0]?.optionId ??
          null
        p.resolve(allow)
        this.emit({ t: 'permission-resolved', reqId })
      }
      this.pending.clear()
    }
    if (!this.sessionId) return
    const wanted =
      mode === 'bypassPermissions'
        ? [
            ...MODE_IDS.bypassPermissions,
            ...MODE_IDS.auto,
            ...MODE_IDS.acceptEdits,
            ...MODE_IDS.default
          ]
        : (MODE_IDS[mode] ?? [])
    const modeId = wanted.find((m) => this.modes.includes(m))
    if (modeId) {
      await this.request('session/set_mode', { sessionId: this.sessionId, modeId })
      return
    }
    // Some agents (omp) expose the mode as a session config option instead.
    const opt = this.option('mode')
    const value = opt?.options?.find((o) => wanted.includes(o.value))?.value
    if (value) {
      await this.setOption('mode', value)
      return
    }
    if (mode !== 'bypassPermissions' && (this.modes.length || opt))
      throw new Error(`${this.o.agent} has no "${mode}" mode`)
  }

  /* ----- a turn ----- */

  async send(text: string, attachments: Attachment[] = [], echo = true): Promise<void> {
    this.clearInteractive()
    if (!this.running) await this.start({ cwd: this.cwd, resume: this.sessionId ?? undefined })
    const summaries: AttachmentSummary[] = attachments.map((a) => ({ kind: a.kind, name: a.name }))
    if (this.activeTurns > 0 && this.o.agent !== 'agy') {
      // Non-agy ACP agents may reject concurrent session/prompt: queue for right after this turn.
      if (echo)
        this.emit({ t: 'user', text, ...(summaries.length ? { attachments: summaries } : {}) })
      this.queue.push({ text, attachments, echo: false })
      return
    }
    if (this.activeTurns > 0) {
      this.flushText()
      // Mid-turn steering on agy: pre-steering text and interactive prompts belong to the old path.
      this.lastText = ''
      this.pendingPlan = null
      this.pendingAsk = null
    }
    if (echo)
      this.emit({ t: 'user', text, ...(summaries.length ? { attachments: summaries } : {}) })
    await this.runTurn(text, attachments)
  }

  private async runTurn(text: string, attachments: Attachment[]): Promise<void> {
    const gen = this.gen
    const turnStart = Date.now()
    this.activeTurns++
    if (this.activeTurns === 1) {
      this.turnStartedAt = turnStart
      this.lastText = ''
      this.pendingPlan = null
      this.pendingAsk = null
      this.emit({ t: 'busy', busy: true })
    }
    // The turns it missed on other engines go in front, once (hidden from the log).
    const prompt: Record<string, unknown>[] = [
      { type: 'text', text: this.brief ? `${this.brief}\n\n${text}` : text }
    ]
    this.brief = ''
    for (const a of attachments) {
      if (a.kind === 'image' && a.data)
        prompt.push({ type: 'image', mimeType: a.mediaType ?? 'image/png', data: a.data })
      else if (a.path) prompt.push({ type: 'resource_link', uri: `file://${a.path}`, name: a.name })
    }
    let stopReason = ''
    let error: string | null = null
    let tokens: { input: number; output: number; cache: number } | undefined
    try {
      const r = await this.request<{
        stopReason?: string
        usage?: {
          inputTokens?: number
          outputTokens?: number
          thoughtTokens?: number
          cachedReadTokens?: number
          cachedWriteTokens?: number
        }
      }>('session/prompt', { sessionId: this.sessionId, prompt })
      stopReason = r?.stopReason ?? 'end_turn'
      const u = r?.usage
      if (u)
        tokens = {
          input: u.inputTokens ?? 0,
          output: (u.outputTokens ?? 0) + (u.thoughtTokens ?? 0),
          cache: (u.cachedReadTokens ?? 0) + (u.cachedWriteTokens ?? 0)
        }
    } catch (err) {
      error = (err as Error).message
    }
    // Process was already stopped or crashed and cleaned up by stop()/ended().
    if (this.gen !== gen) return
    this.activeTurns = Math.max(0, this.activeTurns - 1)
    if (this.activeTurns > 0) {
      // Superseded by a concurrent mid-turn steering prompt (agy immediately resolves the earlier
      // session/prompt with empty end_turn while keeping the cascade running). Stay busy and wait
      // for the active steering prompt to finish before emitting result / narrator / busy=false.
      if (error) this.emit({ t: 'error', message: error })
      return
    }
    this.flushText()
    // Antigravity's ask_question ends the turn in status "pending": close the tool card cleanly
    // so the log doesn't mark it as a failed/unfinished tool error.
    if (!error && stopReason === 'end_turn' && this.pendingAsk) {
      const t = this.tools.get(this.pendingAsk.toolCallId)
      if (t && !t.done) {
        t.done = true
        this.emit({
          t: 'tool-result',
          toolUseId: this.pendingAsk.toolCallId,
          content: 'Waiting for your answers',
          isError: false
        })
      }
    }
    if (error) this.emit({ t: 'error', message: error })
    // Invalidate quota cache right after a turn finishes so the meters reflect updated usage.
    this.limitsCache = null
    const startedAt = this.turnStartedAt || turnStart
    this.emit({
      t: 'result',
      isError: !!error || stopReason === 'refusal',
      interrupted: stopReason === 'cancelled',
      subtype: error ? 'error' : stopReason === 'end_turn' ? 'success' : stopReason,
      text: this.lastText,
      costUsd: 0,
      turnCostUsd: 0,
      durationMs: Date.now() - startedAt,
      numTurns: 1,
      ...(tokens ? { tokens } : {}),
      model: this.currentModel()
    })
    const next = this.queue.shift()
    if (next && !error && stopReason !== 'cancelled') {
      await this.runTurn(next.text, next.attachments)
      return
    }
    this.emit({ t: 'busy', busy: false })
    if (!error && stopReason === 'end_turn') {
      if (this.pendingAsk) {
        this.openAskQuestion()
      } else {
        this.findFreshPlan(startedAt)
        if (this.pendingPlan) this.openPlanReview()
      }
    }
  }

  /** Bridge Antigravity's ask_question tool call into the shared AskQuestion dialog. */
  private openAskQuestion(): void {
    const info = this.pendingAsk
    this.pendingAsk = null
    if (!info?.questions.length) return
    const reqId = `ask-${randomUUID()}`
    this.askReqId = reqId
    this.emit({
      t: 'permission-request',
      reqId,
      toolName: 'AskUserQuestion',
      input: { questions: info.questions }
    })
  }

  /** Bridge Antigravity's RequestFeedback plan artifact into the shared PlanReview dialog. */
  private openPlanReview(): void {
    const info = this.pendingPlan
    this.pendingPlan = null
    if (!info) return
    let plan = info.content
    if (info.path) {
      try {
        plan = readFileSync(info.path, 'utf8')
      } catch {
        /* fall back to Content from tool_call */
      }
    }
    if (!plan.trim()) return
    const reqId = `plan-${randomUUID()}`
    this.planReviewReqId = reqId
    this.emit({
      t: 'permission-request',
      reqId,
      toolName: 'ExitPlanMode',
      input: {
        plan,
        ...(info.path ? { planFilePath: info.path } : {})
      }
    })
  }

  async interrupt(): Promise<void> {
    this.queue = []
    this.pendingPlan = null
    this.pendingAsk = null
    this.clearInteractive()
    for (const [reqId, p] of this.pending) {
      p.resolve(null)
      this.emit({ t: 'permission-resolved', reqId })
    }
    this.pending.clear()
    if (this.activeTurns > 0 && this.sessionId)
      this.notify('session/cancel', { sessionId: this.sessionId })
  }

  respondPermission(reqId: string, decision: PermissionDecision, extra?: PermissionExtra): void {
    if (reqId === this.askReqId) {
      this.askReqId = null
      this.emit({ t: 'permission-resolved', reqId })
      if (decision === 'allow' && extra?.answers) {
        const entries = Object.entries(extra.answers)
        const reply =
          entries.length === 1
            ? `${entries[0][0]}\n${entries[0][1]}`
            : entries.map(([q, a], i) => `${i + 1}. ${q}\n   → ${a}`).join('\n')
        void this.send(reply, [], true).catch((err) =>
          this.emit({ t: 'error', message: (err as Error).message })
        )
      } else {
        const msg =
          extra?.message?.trim() ||
          'The user skipped these questions. Carry on with your best judgment.'
        void this.send(msg, [], false).catch((err) =>
          this.emit({ t: 'error', message: (err as Error).message })
        )
      }
      return
    }
    if (reqId === this.planReviewReqId) {
      this.planReviewReqId = null
      this.emit({ t: 'permission-resolved', reqId })
      if (decision === 'allow') {
        const mode = extra?.mode
        void (async () => {
          if (mode) await this.setPermissionMode(mode).catch(() => undefined)
          await this.send('Plan approved. Please proceed with implementing the plan.', [], false)
        })().catch((err) => this.emit({ t: 'error', message: (err as Error).message }))
      } else {
        const notes = extra?.message?.trim()
        if (notes) {
          void this.send(notes, [], true).catch((err) =>
            this.emit({ t: 'error', message: (err as Error).message })
          )
        }
      }
      return
    }
    const p = this.pending.get(reqId)
    if (!p) return
    this.pending.delete(reqId)
    const byKind = (...kinds: string[]): string | null =>
      p.options.find((o) => kinds.includes(o.kind))?.optionId ?? null
    const optionId =
      decision === 'allow'
        ? byKind('allow_once', 'allow_always')
        : decision === 'allow-session'
          ? byKind('allow_always', 'allow_once')
          : byKind('reject_once', 'reject_always')
    p.resolve(optionId)
    this.emit({ t: 'permission-resolved', reqId })
  }

  /* ----- Antigravity Remote Control (machine-wide daemon) & Claude-only stubs ----- */

  private runAgy(args: string[], timeout = 20_000): Promise<{ ok: boolean; out: string }> {
    const env = { ...process.env }
    delete env.GEMINI_API_KEY
    return new Promise((resolve) =>
      execFile(this.o.command, args, { env, timeout }, (err, stdout, stderr) =>
        resolve({ ok: !err, out: `${stdout ?? ''}\n${stderr ?? ''}`.trim() })
      )
    )
  }

  private async queryRemoteStatus(): Promise<{ active: boolean; detail: string }> {
    const { ok, out } = await this.runAgy(['remote-control', 'status'], 10_000)
    if (!ok) return { active: false, detail: '' }
    const active = /daemon status:\s*(active|running)/i.test(out)
    const nameMatch = /instance name:\s*(.+)/i.exec(out)
    const rawName = nameMatch?.[1]?.trim() ?? ''
    const detail = rawName && !/not assigned yet/i.test(rawName) ? rawName : ''
    return { active, detail }
  }

  private async syncRemoteStatus(): Promise<void> {
    const st = await this.queryRemoteStatus()
    this.emit({ t: 'remote', state: st.active ? 'ready' : 'off', detail: st.detail || undefined })
    this.o.onRemote?.(st.active)
  }

  async rewind(): Promise<never> {
    throw claudeOnly('Rewind')
  }
  async listMcp(): Promise<never[]> {
    return []
  }
  async toggleMcp(): Promise<void> {
    throw claudeOnly('MCP management')
  }
  async reconnectMcp(): Promise<void> {
    throw claudeOnly('MCP management')
  }
  async reloadPlugins(): Promise<void> {
    // The agent loads its own plugins.
  }
  async setRemote(on: boolean): Promise<void> {
    if (this.o.agent !== 'agy') throw claudeOnly('Remote Control')
    if (!on) {
      const r = await this.runAgy(['remote-control', 'stop'])
      this.emit({ t: 'remote', state: 'off' })
      this.o.onRemote?.(false)
      if (!r.ok) throw new Error(r.out || 'Could not stop Antigravity Remote Control')
      return
    }
    this.emit({ t: 'remote', state: 'connecting' })
    const r = await this.runAgy(['remote-control', 'start'])
    if (!r.ok) {
      this.emit({ t: 'remote', state: 'failed', detail: r.out })
      throw new Error(r.out || 'Could not start Antigravity Remote Control')
    }
    const st = await this.queryRemoteStatus()
    this.emit({ t: 'remote', state: 'ready', detail: st.detail || undefined })
    this.o.onRemote?.(true)
  }
  wantRemote(): void {
    // Antigravity's daemon is machine-wide and managed by systemd; syncRemoteStatus() reads it.
  }
  async setUltracode(): Promise<void> {
    throw claudeOnly('Ultracode')
  }
  wantUltracode(): void {
    // Ultracode is Claude's.
  }

  private limitsCache: {
    at: number
    groups: { name: string; fiveHour: LimitWindow | null; week: LimitWindow | null }[]
  } | null = null

  /**
   * Antigravity's own quota (`agy usage --json`: 5-hour and weekly limits per model group —
   * Gemini Models vs Claude and GPT models), shown on the same meters as Claude's plan.
   */
  async fetchLimits(): Promise<Limits | null> {
    if (this.o.agent !== 'agy') return null
    let groups =
      this.limitsCache && Date.now() - this.limitsCache.at < 15_000 ? this.limitsCache.groups : null
    if (!groups) {
      const env = { ...process.env }
      delete env.GEMINI_API_KEY
      const out = await new Promise<string>((resolve) =>
        execFile(this.o.command, ['usage', '--json'], { env, timeout: 20_000 }, (err, stdout) =>
          resolve(err ? '' : stdout)
        )
      )
      groups = parseAgyUsage(out)
      this.limitsCache = { at: Date.now(), groups }
    }
    if (!groups.length) return null
    const modelId = this.option('model')?.currentValue ?? ''
    const isThirdParty = /claude|gpt/i.test(modelId)
    const picked =
      groups.find((g) => (isThirdParty ? /claude|gpt/i.test(g.name) : /gemini/i.test(g.name))) ??
      groups[0]
    if (!picked.fiveHour && !picked.week) return null
    return {
      fiveHour: picked.fiveHour,
      week: picked.week,
      source: isThirdParty ? 'Antigravity · Claude/GPT' : 'Antigravity'
    }
  }
}

function parseAgyUsage(
  raw: string
): { name: string; fiveHour: LimitWindow | null; week: LimitWindow | null }[] {
  if (!raw.trim()) return []
  try {
    const j = JSON.parse(raw) as {
      command?: {
        data?: {
          groups?: {
            name?: string
            buckets?: { window?: string; remaining_fraction?: number; reset_time?: string }[]
          }[]
        }
      }
    }
    const groups = j.command?.data?.groups
    if (Array.isArray(groups)) {
      return groups.map((g) => {
        let fiveHour: LimitWindow | null = null
        let week: LimitWindow | null = null
        for (const b of g.buckets ?? []) {
          if (typeof b.remaining_fraction !== 'number') continue
          const w: LimitWindow = {
            utilization: Math.min(1, Math.max(0, 1 - b.remaining_fraction)),
            resetsAt: b.reset_time && !b.reset_time.startsWith('1970') ? b.reset_time : null
          }
          if (b.window === '5h') fiveHour = w
          else if (b.window === 'weekly') week = w
        }
        return { name: g.name ?? '', fiveHour, week }
      })
    }
  } catch {
    /* fall back to plain-text parsing */
  }
  const byName = new Map<
    string,
    { name: string; fiveHour: LimitWindow | null; week: LimitWindow | null }
  >()
  for (const line of raw.split('\n')) {
    const [group, label, pct, reset] = line.split('\t')
    if (!group || !pct) continue
    const remaining = parseFloat(pct)
    if (!Number.isFinite(remaining)) continue
    const entry = byName.get(group) ?? { name: group, fiveHour: null, week: null }
    const w: LimitWindow = {
      utilization: Math.min(1, Math.max(0, 1 - remaining / 100)),
      resetsAt: reset && !reset.startsWith('1970') ? reset.trim() : null
    }
    if (/five hour/i.test(label ?? '')) entry.fiveHour = w
    else if (/week/i.test(label ?? '')) entry.week = w
    byName.set(group, entry)
  }
  return [...byName.values()]
}
