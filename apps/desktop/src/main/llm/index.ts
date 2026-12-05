import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AppSettings, LlmKeyStatus, LlmTestResult } from '../../shared/types'
import { recordHelperUsage, type HelperKind } from '../claude/helperUsage'
import { generate, listModels, pickFlash, type GeminiContent, type GeminiModelInfo } from './gemini'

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

/** The chosen model, or the newest Flash this key can use. */
export async function geminiModel(): Promise<string> {
  const chosen = settings?.().llm?.model ?? ''
  if (chosen) return chosen
  const picked = pickFlash(await geminiModels())
  if (!picked) throw new Error('No Gemini Flash model available for this API key')
  return picked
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

/** One Gemini call: system + messages → text. Usage is booked under `kind`. */
export async function geminiComplete(
  system: string,
  contents: GeminiContent[],
  kind: HelperKind,
  o: CompleteOptions = {}
): Promise<string> {
  const model = await geminiModel()
  const r = await generate({
    key: requireKey(),
    model,
    system,
    contents,
    json: o.json,
    timeoutMs: o.timeoutMs ?? 30_000
  })
  recordHelperUsage({ kind, model, provider: 'gemini', costUsd: 0, ...r.usage })
  return r.text.trim()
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
