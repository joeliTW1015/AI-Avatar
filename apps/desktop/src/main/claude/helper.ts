import { query, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { meterResult, type HelperKind } from './helperUsage'
import { cliOptions } from './cliPath'
import { GeminiChat, geminiComplete, geminiActive } from '../llm'

const TIMEOUT_MS = 20_000

/** The app's own Haiku 5.5 calls (`haiku` is 5.5 since SDK 0.3.295) run at low effort; other models keep their default. */
export const helperEffort = (model: string | undefined): { effort?: 'low' } =>
  model === 'haiku' || model?.startsWith('claude-haiku-5-5') ? { effort: 'low' } : {}

function textOf(m: { message: { content: unknown } }): string {
  const content = m.message.content
  return Array.isArray(content)
    ? content
        .map((b: { type: string; text?: string }) => (b.type === 'text' ? (b.text ?? '') : ''))
        .join('')
    : ''
}

/**
 * One small-model call with no tools. With Gemini (Settings → Services) it is one API call and
 * `model` (a Claude id) is ignored; with Claude it spawns the CLI, answers, exits.
 */
export async function askOnce(
  system: string,
  prompt: string,
  model: string,
  kind: HelperKind
): Promise<string> {
  if (geminiActive())
    return geminiComplete(system, [{ role: 'user', parts: [{ text: prompt }] }], kind)
  const q = query({
    prompt,
    options: {
      ...cliOptions(),
      ...(model ? { model } : {}),
      ...helperEffort(model),
      systemPrompt: system,
      tools: [],
      settingSources: [],
      persistSession: false,
      thinking: { type: 'disabled' },
      maxTurns: 1
    }
  })
  let answer = ''
  for await (const m of q) {
    if (m.type === 'assistant' && !m.parent_tool_use_id) answer += textOf(m)
    if (m.type === 'result') {
      meterResult(kind, q, m, model)
      break
    }
  }
  return answer.trim()
}

/**
 * A warm small-model helper for latency-sensitive calls (dictation clean-up): one CLI process
 * kept alive in streaming-input mode, restarted every `maxTurns` asks to keep its context small.
 */
export class WarmHelper {
  private q: Query | null = null
  private push: ((m: SDKUserMessage) => void) | null = null
  private backlog: SDKUserMessage[] = []
  private waiting: ((t: string | null) => void) | null = null
  private turns = 0
  /** Each turn produces an assistant frame and then a result frame; answer from the first only. */
  private answered = false
  private chain: Promise<unknown> = Promise.resolve()
  /** The Gemini path: no process to keep warm, just a short conversation. */
  private gemini: GeminiChat

  constructor(
    private system: () => string,
    private model: () => string,
    private kind: HelperKind,
    private maxTurns = 20
  ) {
    this.gemini = new GeminiChat(system, kind, maxTurns, { timeoutMs: TIMEOUT_MS })
  }

  prewarm(): void {
    if (!geminiActive()) this.ensure()
  }

  close(): void {
    this.gemini.reset()
    this.q?.close()
    this.q = null
    this.push = null
    this.backlog = []
    this.resolve(null)
  }

  ask(prompt: string): Promise<string | null> {
    if (geminiActive()) {
      if (this.q) this.close()
      return this.gemini.ask(prompt)
    }
    const run = this.chain.then(() => this.askNow(prompt))
    this.chain = run.catch(() => null)
    return run
  }

  private resolve(t: string | null): void {
    const w = this.waiting
    this.waiting = null
    w?.(t)
  }

  private ensure(): void {
    if (this.q && this.turns < this.maxTurns) return
    this.close()
    this.turns = 0
    const input: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          const m = this.backlog.shift()
          if (m) return Promise.resolve({ value: m, done: false })
          return new Promise((r) => (this.push = (v) => r({ value: v, done: false })))
        }
      })
    }
    const model = this.model()
    const q = query({
      prompt: input,
      options: {
        ...cliOptions(),
        ...(model ? { model } : {}),
        ...helperEffort(model),
        systemPrompt: this.system(),
        tools: [],
        settingSources: [],
        persistSession: false,
        thinking: { type: 'disabled' }
      }
    })
    this.q = q
    void (async () => {
      try {
        for await (const m of q) {
          if (m.type === 'assistant' && !m.parent_tool_use_id) {
            const t = textOf(m)
            if (t && !this.answered) {
              this.answered = true
              this.resolve(t)
            }
          } else if (m.type === 'result') {
            meterResult(this.kind, q, m, model)
            if (!this.answered) this.resolve(m.subtype === 'success' ? m.result : null)
            this.answered = false
          }
        }
      } catch (err) {
        console.error('[helper] session ended:', err)
      } finally {
        if (this.q === q) this.close()
      }
    })()
  }

  private async askNow(prompt: string): Promise<string | null> {
    this.ensure()
    this.turns++
    const reply = new Promise<string | null>((resolve) => {
      this.waiting = resolve
      setTimeout(() => {
        if (this.waiting !== resolve) return
        this.resolve(null)
        this.close() // a late answer would be mistaken for the next one
      }, TIMEOUT_MS)
    })
    const msg: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content: prompt },
      parent_tool_use_id: null
    }
    if (this.push) {
      const p = this.push
      this.push = null
      p(msg)
    } else this.backlog.push(msg)
    return reply
  }
}
