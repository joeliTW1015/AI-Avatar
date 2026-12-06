import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type {
  Attachment,
  AttachmentSummary,
  ClaudeEvent,
  CommandInfo,
  EffortLevel,
  Limits,
  ModelOption,
  PermissionDecision,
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
  title?: string
  kind?: string
  status?: string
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
  const raw = tc.rawInput ?? {}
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
  private busy = false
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
  private turnStart = 0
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
    return this.busy
  }

  readonly outdated = false

  hasPending(reqId: string): boolean {
    return this.pending.has(reqId)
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
        const { name, input } = mapTool(tc)
        this.tools.set(tc.toolCallId, { name, done: false })
        this.emit({ t: 'tool-use', id: tc.toolCallId, name, input, parentId: null })
        if (tc.status === 'completed' || tc.status === 'failed') this.toolDone(tc)
        return
      }
      case 'tool_call_update': {
        const tc = u as unknown as ToolCall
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
      this.proc = null
      this.sessionId = null
      for (const c of this.calls.values()) c.reject(new Error(`${this.o.agent} stopped (${why})`))
      this.calls.clear()
      for (const p of this.pending.values()) p.resolve(null)
      this.pending.clear()
      if (this.busy) {
        this.busy = false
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
    this.proc = null
    this.sessionId = null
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
    if (!this.sessionId) return
    const wanted = MODE_IDS[mode] ?? []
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
    if (this.modes.length || opt) throw new Error(`${this.o.agent} has no "${mode}" mode`)
  }

  /* ----- a turn ----- */

  async send(text: string, attachments: Attachment[] = [], echo = true): Promise<void> {
    if (this.busy) throw new Error(`${this.o.agent} is still working on the last message`)
    if (!this.running) await this.start({ cwd: this.cwd, resume: this.sessionId ?? undefined })
    const summaries: AttachmentSummary[] = attachments.map((a) => ({ kind: a.kind, name: a.name }))
    if (echo)
      this.emit({ t: 'user', text, ...(summaries.length ? { attachments: summaries } : {}) })
    this.busy = true
    this.turnStart = Date.now()
    this.lastText = ''
    this.emit({ t: 'busy', busy: true })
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
    this.flushText()
    if (error) this.emit({ t: 'error', message: error })
    this.busy = false
    this.emit({
      t: 'result',
      isError: !!error || stopReason === 'refusal',
      interrupted: stopReason === 'cancelled',
      subtype: error ? 'error' : stopReason === 'end_turn' ? 'success' : stopReason,
      text: this.lastText,
      costUsd: 0,
      turnCostUsd: 0,
      durationMs: Date.now() - this.turnStart,
      numTurns: 1,
      ...(tokens ? { tokens } : {}),
      model: this.currentModel()
    })
    this.emit({ t: 'busy', busy: false })
  }

  async interrupt(): Promise<void> {
    for (const [reqId, p] of this.pending) {
      p.resolve(null)
      this.emit({ t: 'permission-resolved', reqId })
    }
    this.pending.clear()
    if (this.busy && this.sessionId) this.notify('session/cancel', { sessionId: this.sessionId })
  }

  respondPermission(reqId: string, decision: PermissionDecision): void {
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

  /* ----- Claude-only ----- */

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
  async setRemote(): Promise<void> {
    throw claudeOnly('Remote Control')
  }
  wantRemote(): void {
    // Remote Control is Claude's.
  }
  async setUltracode(): Promise<void> {
    throw claudeOnly('Ultracode')
  }
  wantUltracode(): void {
    // Ultracode is Claude's.
  }
  private limitsCache: { at: number; value: Limits | null } | null = null

  /**
   * Antigravity's own quota (`agy usage`: the Gemini models' 5-hour and weekly limits, as
   * "remaining %"), shown on the same meters as Claude's plan. Other agents have none.
   */
  async fetchLimits(): Promise<Limits | null> {
    if (this.o.agent !== 'agy') return null
    if (this.limitsCache && Date.now() - this.limitsCache.at < 20_000) return this.limitsCache.value
    const env = { ...process.env }
    delete env.GEMINI_API_KEY
    const out = await new Promise<string>((resolve) =>
      execFile(this.o.command, ['usage'], { env, timeout: 20_000 }, (err, stdout) =>
        resolve(err ? '' : stdout)
      )
    )
    const windows: Limits = { fiveHour: null, week: null }
    for (const line of out.split('\n')) {
      const [group, label, pct, reset] = line.split('\t')
      if (!/gemini/i.test(group ?? '') || !pct) continue
      const remaining = parseFloat(pct)
      if (!Number.isFinite(remaining)) continue
      const w = {
        utilization: Math.min(1, Math.max(0, 1 - remaining / 100)),
        resetsAt: reset && !reset.startsWith('1970') ? reset.trim() : null
      }
      if (/five hour/i.test(label)) windows.fiveHour = w
      else if (/week/i.test(label)) windows.week = w
    }
    const value = windows.fiveHour || windows.week ? windows : null
    this.limitsCache = { at: Date.now(), value }
    return value
  }
}
