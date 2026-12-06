/**
 * OpenCode's free models as the fallback for the app's small calls when Gemini is out of quota
 * or overloaded. They only serve OpenCode itself (calling its endpoint directly is refused), so
 * this drives the user's own opencode CLI over ACP (`opencode acp`), in plan mode and in a
 * folder of its own: one fresh session per call, deleted afterwards so it doesn't pile up in
 * OpenCode's history. Measured 2026-12: ~0.6 s for a session, 2.5–4 s per answer.
 */

import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

/** Tried in this order when no model is set; any other `-free` model after them */
const PREFERRED = ['opencode/deepseek-v4.1-flash-free', 'opencode/mimo-v2.6-flash-free']
const IDLE_MS = 5 * 60_000

interface ConfigOption {
  id: string
  category?: string
  options?: { value: string }[]
}

export class OpenCodeHelper {
  private proc: ChildProcessWithoutNullStreams | null = null
  private ready: Promise<void> | null = null
  private buf = ''
  private nextId = 0
  private calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private texts = new Map<string, string>()
  private idle: NodeJS.Timeout | null = null
  /** Free models that failed recently, until when */
  private bad = new Map<string, number>()

  constructor(
    /** The opencode program (Settings → agents) */
    private command: () => string,
    /** The chosen model ('' = pick a free one) */
    private model: () => string
  ) {}

  private dir(): string {
    const d = join(app.getPath('userData'), 'opencode-helper')
    mkdirSync(d, { recursive: true })
    return d
  }

  private request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (!this.proc) return Promise.reject(new Error('opencode is not running'))
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  private onLine(line: string): void {
    let m: {
      id?: number | string
      method?: string
      params?: { sessionId?: string; update?: Record<string, unknown> }
      result?: unknown
      error?: { message: string }
    }
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    if (m.method === 'session/update') {
      const u = m.params?.update as { sessionUpdate?: string; content?: { text?: string } }
      const sid = m.params?.sessionId ?? ''
      if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.text && this.texts.has(sid))
        this.texts.set(sid, (this.texts.get(sid) ?? '') + u.content.text)
    } else if (m.method && m.id !== undefined) {
      // Permission requests (it should need no tools): refuse.
      this.proc?.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: m.id,
          result: { outcome: { outcome: 'cancelled' } }
        }) + '\n'
      )
    } else if (typeof m.id === 'number') {
      const c = this.calls.get(m.id)
      if (!c) return
      this.calls.delete(m.id)
      if (m.error) c.reject(new Error(m.error.message))
      else c.resolve(m.result)
    }
  }

  private start(): Promise<void> {
    if (this.ready && this.proc) return this.ready
    const proc = spawn(this.command(), ['acp'], {
      cwd: this.dir(),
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
    proc.stderr.resume()
    const ended = (why: string): void => {
      if (this.proc !== proc) return
      this.proc = null
      this.ready = null
      for (const c of this.calls.values()) c.reject(new Error(`opencode stopped (${why})`))
      this.calls.clear()
    }
    proc.on('exit', (code) => ended(`exit ${code}`))
    proc.on('error', (err) => ended(err.message))
    this.ready = this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
    }).then(() => undefined)
    return this.ready
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    this.proc?.kill()
    this.proc = null
    this.ready = null
  }

  private pickModel(config: ConfigOption[]): string | null {
    const opt = config.find((c) => c.id === 'model' || c.category === 'model')
    const free = (opt?.options ?? []).map((o) => o.value).filter((v) => v.endsWith('-free'))
    const now = Date.now()
    const ok = (m: string): boolean => (this.bad.get(m) ?? 0) < now
    const chosen = this.model()
    const order = [
      ...(chosen ? [chosen] : []),
      ...PREFERRED.filter((m) => free.includes(m)),
      ...free.filter((m) => !PREFERRED.includes(m))
    ]
    return order.find(ok) ?? order[0] ?? null
  }

  /**
   * One answer from a free model: system + prompt in one message, no tools. Calls run side by
   * side (a session each), so a slow one doesn't hold up the next.
   */
  async ask(
    system: string,
    prompt: string,
    timeoutMs = 15_000
  ): Promise<{ text: string; model: string }> {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.stop(), IDLE_MS)
    await this.start()
    const cwd = this.dir()
    const s = await this.request<{ sessionId: string; configOptions?: ConfigOption[] }>(
      'session/new',
      { cwd, mcpServers: [] }
    )
    const sid = s.sessionId
    const model = this.pickModel(s.configOptions ?? [])
    if (!model) throw new Error('OpenCode offers no free model')
    this.texts.set(sid, '')
    let timer: NodeJS.Timeout | null = null
    try {
      await this.request('session/set_config_option', {
        sessionId: sid,
        configId: 'mode',
        value: 'plan'
      }).catch(() => undefined)
      await this.request('session/set_config_option', {
        sessionId: sid,
        configId: 'model',
        value: model
      })
      const answer = this.request<{ stopReason?: string }>('session/prompt', {
        sessionId: sid,
        prompt: [
          {
            type: 'text',
            text: `${system}\n\nAnswer the message below directly. Do not use any tools.\n\n---\n\n${prompt}`
          }
        ]
      })
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          this.proc?.stdin.write(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/cancel',
              params: { sessionId: sid }
            }) + '\n'
          )
          reject(new Error(`OpenCode (${model}) timed out`))
        }, timeoutMs)
      })
      await Promise.race([answer, timeout])
      const text = (this.texts.get(sid) ?? '').trim()
      if (!text) throw new Error(`OpenCode (${model}) gave no answer`)
      return { text, model }
    } catch (err) {
      this.bad.set(model, Date.now() + 10 * 60_000)
      throw err
    } finally {
      if (timer) clearTimeout(timer)
      this.texts.delete(sid)
      // Keep OpenCode's own session list clean.
      execFile(
        this.command(),
        ['session', 'delete', sid],
        { cwd, timeout: 20_000 },
        () => undefined
      )
    }
  }
}
