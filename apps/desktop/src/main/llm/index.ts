import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AppSettings, LlmKeyStatus, LlmTestResult } from '../../shared/types'
import { recordHelperUsage, type HelperKind } from '../claude/helperUsage'
import {
  flashCandidates,
  generate,
  isBusy,
  listModels,
  type GeminiContent,
  type GeminiModelInfo,
  type GeminiReply,
  type GeminiRequest
} from './gemini'

/**
 * Which model family runs the app's own small calls. `auto` = Gemini once a key is set,
 * otherwise Claude (so nothing breaks before the user has added a key).
 */
let settings: (() => AppSettings) | null = null

export function configureLlm(get: () => AppSettings): void {
  settings = get
}

/* ---------- API key (encrypted with the OS keyring via safeStorage) ---------- */

const keyFile = (): string => join(app.getPath('userData'), 'gemini-key.bin')
let cachedKey: string | null = null

function storedKey(): string {
  if (cachedKey !== null) return cachedKey
  cachedKey = ''
  try {
    if (existsSync(keyFile())) {
      const raw = readFileSync(keyFile())
      cachedKey = safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(raw)
        : raw.toString('utf8')
    }
  } catch (err) {
    console.error('[llm] could not read the stored Gemini key:', err)
  }
  return cachedKey
}

export function geminiKey(): string {
  return storedKey() || process.env.GEMINI_API_KEY?.trim() || ''
}

export function keyStatus(): LlmKeyStatus {
  const stored = storedKey()
  const env = process.env.GEMINI_API_KEY?.trim() ?? ''
  const key = stored || env
  return {
    set: !!key,
    source: stored ? 'stored' : env ? 'env' : '',
    hint: key ? `…${key.slice(-4)}` : '',
    encrypted: safeStorage.isEncryptionAvailable()
  }
}

export function setKey(key: string): LlmKeyStatus {
  const k = key.trim()
  if (!k) rmSync(keyFile(), { force: true })
  else
    writeFileSync(
      keyFile(),
      safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(k) : Buffer.from(k, 'utf8'),
      { mode: 0o600 }
    )
  cachedKey = k
  models = null
  return keyStatus()
}

/* ---------- provider / model ---------- */

export function geminiActive(): boolean {
  if (!settings) return false
  const p = settings().llm?.provider ?? 'auto'
  return p === 'gemini' || (p === 'auto' && !!geminiKey())
}

let models: Promise<GeminiModelInfo[]> | null = null

export function geminiModels(): Promise<GeminiModelInfo[]> {
  const key = geminiKey()
  if (!key) return Promise.resolve([])
  if (!models) {
    models = listModels(key)
    models.catch(() => (models = null))
  }
  return models
}

/** Models that were busy or timed out recently, until when (ms). */
const cooling = new Map<string, number>()
const COOL_MS = 10 * 60_000

/**
 * The models to try, in order: the chosen one (or the newest Flash) first, then other Flash
 * models as fallbacks; ones that were busy in the last 10 minutes go last.
 */
async function candidates(): Promise<string[]> {
  const chosen = settings?.().llm?.model ?? ''
  let auto: string[] = []
  try {
    auto = flashCandidates(await geminiModels())
  } catch (err) {
    if (!chosen) throw err
  }
  const list = chosen ? [chosen, ...auto.filter((m) => m !== chosen)] : auto
  if (!list.length) throw new Error('No Gemini Flash model available for this API key')
  const now = Date.now()
  const hot = (m: string): boolean => (cooling.get(m) ?? 0) > now
  return [...list.filter((m) => !hot(m)), ...list.filter(hot)]
}

/** The model the next call will try first. */
export async function geminiModel(): Promise<string> {
  return (await candidates())[0]
}

function requireKey(): string {
  const key = geminiKey()
  if (!key) throw new Error('No Gemini API key (Settings → Services)')
  return key
}

/* ---------- calls ---------- */

export interface CompleteOptions {
  json?: boolean
  timeoutMs?: number
}

/**
 * One Gemini call: system + messages → text. Usage is booked under `kind`. A busy or slow model
 * gets a shorter slice of the time budget and is skipped for 10 minutes; the next one is tried.
 */
export async function geminiComplete(
  system: string,
  contents: GeminiContent[],
  kind: HelperKind,
  o: CompleteOptions = {}
): Promise<string> {
  const { reply, model } = await geminiRun({ system, contents, json: o.json }, o.timeoutMs)
  recordHelperUsage({ kind, model, provider: 'gemini', costUsd: 0, ...reply.usage })
  return reply.text.trim()
}

/**
 * generateContent with the model fallback: `model` (or the setting) first, other Flash models
 * when it is busy. Returns which model answered.
 */
export async function geminiRun(
  req: Omit<GeminiRequest, 'key' | 'model' | 'timeoutMs'> & { model?: string },
  timeoutMs = 30_000,
  retried = false
): Promise<{ reply: GeminiReply; model: string }> {
  const key = requireKey()
  const waits: number[] = []
  const all = await candidates()
  const list = (req.model ? [req.model, ...all.filter((m) => m !== req.model)] : all).slice(0, 3)
  const deadline = Date.now() + timeoutMs
  let last: unknown = null
  for (let i = 0; i < list.length; i++) {
    const model = list[i]
    const left = deadline - Date.now()
    if (left < 1500) break
    const slice = Math.floor(i < list.length - 1 ? Math.min(left, Math.max(6000, left / 2)) : left)
    try {
      const reply = await generate({ ...req, key, model, timeoutMs: slice })
      return { reply, model }
    } catch (err) {
      last = err
      // With search grounding a 429 is usually the search quota: let the caller drop search.
      if (
        !isBusy(err) ||
        req.signal?.aborted ||
        (req.googleSearch && (err as { status?: number }).status === 429)
      )
        throw err
      // A rate limit says how long it lasts; overload / timeouts get the full cool-down.
      const retryMs = (err as { retryMs?: number }).retryMs
      cooling.set(model, Date.now() + (retryMs ?? COOL_MS))
      if (retryMs !== undefined) waits.push(retryMs)
      console.warn(`[llm] ${model} busy (${(err as Error).message.slice(0, 80)}), trying the next`)
    }
  }
  // Every model is rate-limited: wait once for the shortest limit if the budget allows.
  const wait = waits.length ? Math.min(...waits) + 250 : Infinity
  if (!retried && wait < deadline - Date.now() - 3000 && !req.signal?.aborted) {
    console.warn(`[llm] all models rate-limited; waiting ${Math.round(wait / 1000)} s`)
    await new Promise((r) => setTimeout(r, wait))
    cooling.delete(list[0])
    return geminiRun(req, deadline - Date.now(), true)
  }
  throw last ?? new Error('Gemini timed out')
}

/**
 * A short running conversation with a fixed system prompt (the narrator, dictation clean-up):
 * earlier exchanges stay in context until `maxTurns` asks, then it starts over.
 * Asks run one at a time; a failed or timed-out ask resets the conversation.
 */
export class GeminiChat {
  private history: GeminiContent[] = []
  private turns = 0
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private system: () => string,
    private kind: HelperKind,
    private maxTurns: number,
    private o: CompleteOptions = {}
  ) {}

  reset(): void {
    this.history = []
    this.turns = 0
  }

  ask(prompt: string): Promise<string | null> {
    const run = this.chain.then(() => this.askNow(prompt))
    this.chain = run.catch(() => null)
    return run
  }

  private async askNow(prompt: string): Promise<string | null> {
    if (this.turns >= this.maxTurns) this.reset()
    const user: GeminiContent = { role: 'user', parts: [{ text: prompt }] }
    try {
      const text = await geminiComplete(this.system(), [...this.history, user], this.kind, this.o)
      if (!text) return null
      this.history.push(user, { role: 'model', parts: [{ text }] })
      this.turns++
      return text
    } catch (err) {
      console.error(`[llm] ${this.kind} ask failed:`, (err as Error).message)
      this.reset()
      return null
    }
  }
}

/** Settings → Services "Test": one tiny call with the current key and model. */
export async function testGemini(): Promise<LlmTestResult> {
  const t0 = Date.now()
  let model = ''
  try {
    model = await geminiModel()
    const r = await generate({
      key: requireKey(),
      model,
      contents: [{ role: 'user', parts: [{ text: 'Reply with the single word: ready' }] }],
      timeoutMs: 20_000
    })
    return { ok: true, model, reply: r.text.trim().slice(0, 40), ms: Date.now() - t0 }
  } catch (err) {
    return { ok: false, model, error: (err as Error).message, ms: Date.now() - t0 }
  }
}
