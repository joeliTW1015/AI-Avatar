import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, net } from 'electron'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type {
  AppSettings,
  Attachment,
  AttachmentSummary,
  ClaudeEvent,
  CommandInfo,
  EffortLevel,
  ModelOption,
  PermissionDecision
} from '../../shared/types'
import { avatarToolDefs, AVATAR_MCP } from '../claude/avatarTools'
import { recordHelperUsage } from '../claude/helperUsage'
import { geminiModel, geminiModels, geminiRun } from '../llm'
import { forGemini, type GeminiContent, type GeminiPart } from '../llm/gemini'
import { holdLocal, releaseLocal } from '../llm/localLlm'
import { chatCompletion, listOaiModels, type OaiMessage, type OaiToolCall } from '../llm/openai'
import { claudeOnly, type Backend } from './types'

/** Where an API chat page's replies come from */
export type ApiSource = 'gemini' | 'local'

/** One stored exchange line (`<userData>/chats/<appId>.jsonl`) */
interface Turn {
  role: 'user' | 'assistant'
  text: string
  at: number
  attachments?: AttachmentSummary[]
  /** No answer came (error / interrupted): shown in the log, left out of the model's context */
  failed?: boolean
}

export interface ApiChatOptions {
  source: ApiSource
  /** The AppSession id: names the transcript file */
  appId: string
  /** The page id: holds the local model while the page is open */
  pageId: string
  settings: () => AppSettings
  /** This session's own model ('' = the source's default) */
  model: () => string
  /** This session's effort ('' = Auto: little thinking, quick replies) — Gemini only */
  effort?: () => EffortLevel | ''
  /** Her chat system prompt (the API variant) */
  system: () => string
  /** The Claude transcript to carry over the first time (user / assistant text), if any */
  importClaude?: () => Promise<{ role: 'user' | 'assistant'; text: string; at?: number }[]>
}

type Listener = (ev: ClaudeEvent) => void
type ToolDef = ReturnType<typeof avatarToolDefs>[number]

/** Messages kept in the model's context (older ones stay in the transcript and the log) */
const CONTEXT_TURNS = 40
/** Tool round trips per message before giving up */
const MAX_ROUNDS = 8
const SCREEN = 'see_screen'
const mcpName = (t: string): string => `mcp__${AVATAR_MCP}__${t}`

const transcriptDir = (): string => join(app.getPath('userData'), 'chats')

/* ---------- web_fetch: read a page (no private addresses) ---------- */

const PRIVATE_HOST =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$|\[?f[cd])/i

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
}

const webFetchTool = (): ToolDef =>
  tool(
    'web_fetch',
    'Read a web page (http/https) and get its text, e.g. to check facts, news, prices or the weather on a page you know or found.',
    { url: z.string().describe('The full URL') },
    async ({ url }) => {
      try {
        const u = new URL(url)
        if (!/^https?:$/.test(u.protocol) || PRIVATE_HOST.test(u.hostname))
          throw new Error('Only public http(s) pages can be read')
        const res = await net.fetch(u.toString(), {
          headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) CyberLifeAssistant' },
          signal: AbortSignal.timeout(15_000)
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const type = res.headers.get('content-type') ?? ''
        if (!/text|json|xml/.test(type))
          throw new Error(`Not a text page (${type || 'unknown type'})`)
        const raw = await res.text()
        const text = /html/.test(type) ? htmlToText(raw) : raw
        return { content: [{ type: 'text', text: text.slice(0, 12_000) || '(empty page)' }] }
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true }
      }
    }
  )

/** Until when Gemini's Google Search grounding is skipped (it hit its quota) */
let searchBlockedUntil = 0

/** DuckDuckGo's HTML results page → title, link, snippet (no key needed; works for every source) */
const webSearchTool = (): ToolDef =>
  tool(
    'web_search',
    'Search the web and get the top results (title, link, snippet). Use it for facts, news, prices, the weather, places, products or opening hours, then read a result with web_fetch if the snippets are not enough.',
    { query: z.string().describe('What to search for') },
    async ({ query }) => {
      try {
        const res = await net.fetch(
          `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
          {
            headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) CyberLifeAssistant' },
            signal: AbortSignal.timeout(15_000)
          }
        )
        if (!res.ok) throw new Error(`Search failed (HTTP ${res.status})`)
        const html = await res.text()
        const results: string[] = []
        const re =
          /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/g
        let m: RegExpExecArray | null
        while ((m = re.exec(html)) && results.length < 6) {
          let href = m[1].replace(/&amp;/g, '&')
          const target = /[?&]uddg=([^&]+)/.exec(href)
          if (target) href = decodeURIComponent(target[1])
          if (href.startsWith('//')) href = `https:${href}`
          results.push(`${htmlToText(m[2])}\n${href}\n${htmlToText(m[3])}`)
        }
        return {
          content: [
            {
              type: 'text',
              text: results.length ? results.join('\n\n') : `No results for "${query}".`
            }
          ]
        }
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true }
      }
    }
  )

/* ---------- the session ---------- */

interface Pending {
  resolve: (allow: boolean) => void
}

/**
 * A chat page answered by a chat API instead of Claude Code: Gemini (AI Studio key) or the
 * local model through llm-ctl. Her own tools (music, scenes, to-dos, reminders, app control,
 * memory, the screen) run in this process as function calls; see_screen asks every time.
 * Emits the same events as ClaudeSession, so the log, the narrator and the pet work unchanged.
 */
export class ApiChatSession implements Backend {
  readonly kind = 'api' as const
  sessionId: string | null
  cwd = process.cwd()
  private listeners = new Set<Listener>()
  private turns: Turn[] = []
  private loaded = false
  private busy = false
  private abort: AbortController | null = null
  private pending = new Map<string, Pending>()
  private capabilities: { models: ModelOption[]; commands: CommandInfo[] } | null = null
  private tools: ToolDef[]
  /** Gemini models that refused Google Search next to function calls */
  private noSearch = new Set<string>()
  private local: Promise<void> | null = null
  private disposed = false

  constructor(private o: ApiChatOptions) {
    this.sessionId = `${o.source}:${o.appId}`
    this.tools = [...avatarToolDefs({ remember: true }), webSearchTool(), webFetchTool()]
  }

  /* ----- events ----- */

  on(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(ev: ClaudeEvent): void {
    for (const fn of this.listeners) fn(ev)
  }

  get running(): boolean {
    return this.loaded && !this.disposed
  }

  get working(): boolean {
    return this.busy
  }

  readonly outdated = false

  hasPending(reqId: string): boolean {
    return this.pending.has(reqId)
  }

  /* ----- lifecycle ----- */

  private file(): string {
    return join(transcriptDir(), `${this.o.appId}.jsonl`)
  }

  private persist(t: Turn): void {
    try {
      mkdirSync(transcriptDir(), { recursive: true })
      appendFileSync(this.file(), JSON.stringify(t) + '\n')
    } catch (err) {
      console.error('[api-chat] could not save the transcript:', err)
    }
  }

  private async load(): Promise<void> {
    this.turns = []
    if (existsSync(this.file())) {
      for (const line of readFileSync(this.file(), 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          this.turns.push(JSON.parse(line) as Turn)
        } catch {
          /* a torn last line */
        }
      }
    } else if (this.o.importClaude) {
      // First time on this source: carry the conversation over from Claude.
      try {
        for (const m of await this.o.importClaude()) {
          const t: Turn = { role: m.role, text: m.text, at: m.at ?? Date.now() }
          this.turns.push(t)
          this.persist(t)
        }
      } catch (err) {
        console.error('[api-chat] could not import the Claude transcript:', err)
      }
    }
  }

  async start(opts: { cwd: string; resume?: string; forkAt?: string }): Promise<void> {
    this.cwd = opts.cwd
    this.disposed = false
    await this.load()
    this.loaded = true
    const events: ClaudeEvent[] = this.turns.map((t, i) =>
      t.role === 'user'
        ? {
            t: 'user',
            text: t.text,
            at: t.at,
            ...(t.attachments ? { attachments: t.attachments } : {})
          }
        : { t: 'text', blockKey: `h${i}`, text: t.text, at: t.at }
    )
    if (events.length)
      this.emit({ t: 'history', sessionId: this.sessionId ?? '', cwd: this.cwd, events })
    this.emit({
      t: 'init',
      sessionId: this.sessionId ?? '',
      model: this.label(),
      cwd: this.cwd,
      permissionMode: 'acceptEdits'
    })
    void this.loadCapabilities()
    if (this.o.source === 'local') this.holdModel()
  }

  async open(_id: string, cwd: string): Promise<void> {
    await this.start({ cwd })
  }

  async restartInPlace(): Promise<void> {
    await this.start({ cwd: this.cwd })
  }

  async stop(): Promise<void> {
    await this.interrupt()
    if (this.o.source === 'local') {
      releaseLocal(this.o.pageId, this.o.settings().local.endpoint)
      this.local = null
    }
  }

  async dispose(): Promise<void> {
    await this.stop()
    this.disposed = true
    this.listeners.clear()
  }

  /* ----- models ----- */

  private model(): string {
    const s = this.o.settings()
    return (
      this.o.model() ||
      // Gemini: empty = the newest Flash (geminiRun's chat family); small calls use Flash-Lite.
      (this.o.source === 'local' ? s.local.model : s.chat.geminiModel || '')
    )
  }

  private label(): string {
    return `${this.o.source === 'local' ? 'Local' : 'Gemini'} · ${this.model() || 'auto'}`
  }

  private holdModel(): void {
    const s = this.o.settings()
    this.local = holdLocal(this.o.pageId, s.local.endpoint, this.model(), (phase) => {
      if (phase === 'loading') this.emit({ t: 'busy', busy: true })
    }).finally(() => {
      if (!this.busy) this.emit({ t: 'busy', busy: false })
    })
    this.local.catch((err) => this.emit({ t: 'error', message: (err as Error).message }))
  }

  private async loadCapabilities(): Promise<void> {
    try {
      const list =
        this.o.source === 'local'
          ? await listOaiModels(this.o.settings().local.endpoint)
          : (await geminiModels()).filter(
              (m) =>
                !/tts|image|transcribe|robotics|computer-use|embedding|customtools|nano-banana/.test(
                  m.id
                )
            )
      // What "Default" means here: the model a message goes to when the page has no pick.
      const fallback =
        this.o.source === 'local'
          ? this.o.settings().local.model
          : this.o.settings().chat.geminiModel || (await geminiModel('chat').catch(() => ''))
      this.capabilities = {
        models: list.map((m) => ({
          ...(m.id === fallback ? { current: true } : {}),
          value: m.id,
          displayName: m.name,
          description: '',
          // Gemini thinking levels; the local model has none to set.
          efforts: 'thinking' in m && m.thinking ? (['low', 'medium', 'high'] as EffortLevel[]) : []
        })),
        commands: []
      }
      this.emit({ t: 'capabilities', ...this.capabilities })
    } catch (err) {
      console.error('[api-chat] model list:', (err as Error).message)
    }
  }

  getCapabilities(): { models: ModelOption[]; commands: CommandInfo[] } | null {
    return this.capabilities
  }

  async setModel(): Promise<void> {
    // The registry already holds the new choice; model() reads it on the next message.
    if (this.o.source === 'local' && this.loaded) {
      releaseLocal(this.o.pageId, this.o.settings().local.endpoint)
      this.holdModel()
    }
  }

  async setEffort(): Promise<void> {
    // The registry holds the choice; thinking() reads it on the next message.
  }

  /** The page's effort as Gemini thinking (Auto: as little as the model allows, for quick replies) */
  private thinking(model: string | undefined): Record<string, unknown> | undefined {
    const effort = this.o.effort?.() ?? ''
    if (!effort) return undefined
    const level = effort === 'low' ? 'low' : effort === 'medium' ? 'medium' : 'high'
    // Gemini 2.x takes a token budget instead of a level.
    if (/gemini-2\./.test(model ?? ''))
      return { thinkingBudget: level === 'low' ? 1024 : level === 'medium' ? 4096 : 16384 }
    return { thinkingLevel: level }
  }

  async setPermissionMode(): Promise<void> {
    // Her tools run without asking; see_screen always asks.
  }

  /* ----- a turn ----- */

  async send(text: string, attachments: Attachment[] = [], echo = true): Promise<void> {
    if (this.busy) throw new Error('She is still answering')
    if (!this.loaded) await this.start({ cwd: this.cwd })
    const summaries: AttachmentSummary[] = attachments.map((a) => ({ kind: a.kind, name: a.name }))
    const userTurn: Turn = {
      role: 'user',
      text,
      at: Date.now(),
      ...(summaries.length ? { attachments: summaries } : {})
    }
    if (echo)
      this.emit({ t: 'user', text, ...(summaries.length ? { attachments: summaries } : {}) })
    this.busy = true
    this.emit({ t: 'busy', busy: true })
    const t0 = Date.now()
    const abort = new AbortController()
    this.abort = abort
    const tokens = { input: 0, output: 0, cache: 0 }
    let model = this.model()
    let answer = ''
    let rounds = 0
    let error: string | null = null
    try {
      if (this.o.source === 'local') {
        if (!this.local) this.holdModel()
        await this.local
      }
      const history = this.turns.filter((t) => !t.failed).slice(-CONTEXT_TURNS)
      const r =
        this.o.source === 'gemini'
          ? await this.runGemini(history, text, attachments, abort.signal, tokens)
          : await this.runLocal(history, text, attachments, abort.signal, tokens)
      answer = r.text
      model = r.model
      rounds = r.rounds
    } catch (err) {
      if (!abort.signal.aborted) error = (err as Error).message
    }
    const interrupted = abort.signal.aborted
    this.abort = null
    if (!answer) userTurn.failed = true
    this.turns.push(userTurn)
    this.persist(userTurn)
    if (answer) {
      const reply: Turn = { role: 'assistant', text: answer, at: Date.now() }
      this.turns.push(reply)
      this.persist(reply)
      this.emit({ t: 'text', blockKey: randomUUID(), text: answer })
    }
    if (error) this.emit({ t: 'error', message: error })
    recordHelperUsage({
      kind: 'narrator',
      model,
      provider: this.o.source === 'local' ? undefined : 'gemini',
      costUsd: 0,
      ...tokens
    })
    this.busy = false
    this.emit({
      t: 'result',
      isError: !!error,
      interrupted,
      subtype: error ? 'error' : interrupted ? 'interrupted' : 'success',
      text: answer,
      costUsd: 0,
      turnCostUsd: 0,
      durationMs: Date.now() - t0,
      numTurns: rounds,
      tokens,
      model
    })
    this.emit({ t: 'busy', busy: false })
  }

  async interrupt(): Promise<void> {
    this.abort?.abort()
    for (const [reqId, p] of this.pending) {
      p.resolve(false)
      this.emit({ t: 'permission-resolved', reqId })
    }
    this.pending.clear()
  }

  respondPermission(reqId: string, decision: PermissionDecision): void {
    const p = this.pending.get(reqId)
    if (!p) return
    this.pending.delete(reqId)
    p.resolve(decision === 'allow' || decision === 'allow-session')
    this.emit({ t: 'permission-resolved', reqId })
  }

  /** Run one of her tools: emits tool-use / tool-result, asks first for the screen. */
  private async callTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<{ text: string; images: { mimeType: string; data: string }[]; isError: boolean }> {
    const id = randomUUID()
    const full = mcpName(name)
    this.emit({ t: 'tool-use', id, name: full, input: args, parentId: null })
    const tool = this.tools.find((t) => t.name === name)
    let out: { text: string; images: { mimeType: string; data: string }[]; isError: boolean }
    if (!tool) out = { text: `No tool named ${name}`, images: [], isError: true }
    else if (name === SCREEN && !(await this.ask(full, args, signal)))
      out = { text: 'The user declined the screenshot.', images: [], isError: true }
    else {
      try {
        const parsed = z.object(tool.inputSchema).safeParse(args)
        if (!parsed.success) throw new Error(`Bad arguments: ${parsed.error.message.slice(0, 300)}`)
        const r = (await tool.handler(parsed.data, {})) as {
          content: (
            { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
          )[]
          isError?: boolean
        }
        out = {
          text: r.content
            .filter((c) => c.type === 'text')
            .map((c) => (c as { text: string }).text)
            .join('\n'),
          images: r.content
            .filter((c) => c.type === 'image')
            .map((c) => ({
              mimeType: (c as { mimeType: string }).mimeType,
              data: (c as { data: string }).data
            })),
          isError: !!r.isError
        }
      } catch (err) {
        out = { text: (err as Error).message, images: [], isError: true }
      }
    }
    this.emit({
      t: 'tool-result',
      toolUseId: id,
      content: out.text.slice(0, 4000),
      isError: out.isError,
      ...(out.images.length
        ? { images: out.images.map((i) => `data:${i.mimeType};base64,${i.data}`) }
        : {})
    })
    return out
  }

  private ask(
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false)
    const reqId = randomUUID()
    return new Promise((resolve) => {
      this.pending.set(reqId, { resolve })
      this.emit({ t: 'permission-request', reqId, toolName, input, noAlwaysAllow: true })
    })
  }

  private declarations(): {
    name: string
    description: string
    parameters: Record<string, unknown>
  }[] {
    return this.tools.map((t) => {
      const schema = z.toJSONSchema(z.object(t.inputSchema)) as Record<string, unknown>
      delete schema.$schema
      delete schema.additionalProperties
      return { name: t.name, description: t.description, parameters: schema }
    })
  }

  private async runGemini(
    history: Turn[],
    text: string,
    attachments: Attachment[],
    signal: AbortSignal,
    tokens: { input: number; output: number; cache: number }
  ): Promise<{ text: string; model: string; rounds: number }> {
    const contents: GeminiContent[] = history.map((t) => ({
      role: t.role === 'user' ? 'user' : 'model',
      parts: [{ text: t.text }]
    }))
    const parts: GeminiPart[] = [{ text }]
    for (const a of attachments)
      if (a.data && (a.kind === 'image' || a.kind === 'pdf'))
        parts.push({ inlineData: { mimeType: a.mediaType ?? 'image/png', data: a.data } })
    contents.push({ role: 'user', parts })
    const tools = this.declarations().map((d) => ({ ...d, parameters: forGemini(d.parameters) }))
    let model: string | undefined = this.model() || undefined
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const search = !this.noSearch.has(model ?? '') && Date.now() > searchBlockedUntil
      let res
      try {
        res = await geminiRun(
          {
            model,
            family: 'chat',
            thinking: this.thinking(model),
            system: this.o.system(),
            contents,
            tools,
            googleSearch: search,
            signal
          },
          120_000
        )
      } catch (err) {
        const status = (err as { status?: number }).status
        // Search grounding has its own quota (none on some free keys): go on without it for an hour.
        if (search && status === 429) {
          searchBlockedUntil = Date.now() + 60 * 60_000
          console.warn('[api-chat] Google Search grounding unavailable (quota); using web_search')
          round--
          continue
        }
        // Some models take no built-in search next to function calls: retry without it.
        if (search && status === 400 && /search|tool/i.test((err as Error).message)) {
          this.noSearch.add(model ?? '')
          round--
          continue
        }
        throw err
      }
      const answered = res.model
      model = answered
      tokens.input += res.reply.usage.input
      tokens.output += res.reply.usage.output
      tokens.cache += res.reply.usage.cache
      const calls = res.reply.parts.filter((p) => p.functionCall)
      if (!calls.length) return { text: res.reply.text.trim(), model: answered, rounds: round }
      // Keep the model's own parts (thought signatures included) in the conversation.
      contents.push({ role: 'model', parts: res.reply.parts })
      const responses: GeminiPart[] = []
      const images: GeminiPart[] = []
      for (const c of calls) {
        const fc = c.functionCall!
        const out = await this.callTool(fc.name, fc.args ?? {}, signal)
        if (signal.aborted) throw new Error('interrupted')
        responses.push({
          functionResponse: {
            name: fc.name,
            ...(fc.id ? { id: fc.id } : {}),
            response: out.isError ? { error: out.text } : { result: out.text }
          }
        })
        for (const i of out.images) images.push({ inlineData: i })
      }
      contents.push({ role: 'user', parts: [...responses, ...images] })
    }
    throw new Error('Too many tool steps for one message')
  }

  private async runLocal(
    history: Turn[],
    text: string,
    attachments: Attachment[],
    signal: AbortSignal,
    tokens: { input: number; output: number; cache: number }
  ): Promise<{ text: string; model: string; rounds: number }> {
    const s = this.o.settings()
    const model = this.model()
    const messages: OaiMessage[] = [
      { role: 'system', content: this.o.system() },
      ...history.map((t): OaiMessage =>
        t.role === 'user'
          ? { role: 'user', content: t.text }
          : { role: 'assistant', content: t.text }
      )
    ]
    const images = attachments.filter((a) => a.kind === 'image' && a.data)
    messages.push({
      role: 'user',
      content: images.length
        ? [
            { type: 'text', text },
            ...images.map((a) => ({
              type: 'image_url' as const,
              image_url: { url: `data:${a.mediaType ?? 'image/png'};base64,${a.data}` }
            }))
          ]
        : text
    })
    const tools = this.declarations()
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const r = await chatCompletion({ endpoint: s.local.endpoint, model, messages, tools, signal })
      tokens.input += r.usage.input
      tokens.output += r.usage.output
      if (!r.toolCalls.length) return { text: r.text, model, rounds: round }
      messages.push({ role: 'assistant', content: r.text || null, tool_calls: r.toolCalls })
      for (const call of r.toolCalls as OaiToolCall[]) {
        let args: Record<string, unknown> = {}
        try {
          args = JSON.parse(call.function.arguments || '{}')
        } catch {
          /* leave empty: the tool reports bad arguments */
        }
        const out = await this.callTool(call.function.name, args, signal)
        if (signal.aborted) throw new Error('interrupted')
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content:
            (out.isError ? 'Error: ' : '') +
            out.text +
            (out.images.length ? ' (image attached below)' : '')
        })
        if (out.images.length)
          messages.push({
            role: 'user',
            content: out.images.map((i) => ({
              type: 'image_url' as const,
              image_url: { url: `data:${i.mimeType};base64,${i.data}` }
            }))
          })
      }
    }
    throw new Error('Too many tool steps for one message')
  }

  /* ----- Claude-only ----- */

  async rewind(): Promise<never> {
    throw claudeOnly('Rewind')
  }
  async listMcp(): Promise<never[]> {
    return []
  }
  async toggleMcp(): Promise<void> {
    throw claudeOnly('MCP servers')
  }
  async reconnectMcp(): Promise<void> {
    throw claudeOnly('MCP servers')
  }
  async reloadPlugins(): Promise<void> {
    // No plugins outside Claude Code.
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
  async fetchLimits(): Promise<null> {
    return null
  }
}
