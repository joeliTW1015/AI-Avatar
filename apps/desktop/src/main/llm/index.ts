import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AppSettings, LlmKeyStatus, LlmTestResult } from '../../shared/types'
import { recordHelperUsage, type HelperKind } from '../claude/helperUsage'
import { agentCommand } from '../claude/cliPath'
import { localReadyModel } from './localLlm'
import { chatCompletion } from './openai'
import { OpenCodeHelper } from './opencode'
import {
  GeminiError,
  flashCandidates,
  generate,
  isBusy,
  liteCandidates,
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

/** Who answers the small calls right now; told to the user when it changes (a toast). */
export type SmallProvider = 'gemini' | 'opencode' | 'local'
let notify: ((provider: SmallProvider, why: string) => void) | null = null

export function configureLlm(
  get: () => AppSettings,
  onProvider?: (provider: SmallProvider, why: string) => void
): void {
  settings = get
  notify = onProvider ?? null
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
  // Once the Claude subscription is retired nothing falls back to Claude.
  return p === 'gemini' || !!settings().claude?.retired || (p === 'auto' && !!geminiKey())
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
/** The model that answered last, per family — kept across restarts, so the first call after a
 * launch doesn't wait on the overloaded newest Flash again. */
const lastGoodFile = (): string => join(app.getPath('userData'), 'gemini-last.json')
let lastGoodCache: Partial<Record<GeminiFamily, string>> | null = null
const lastGood = {
  get(f: GeminiFamily): string | undefined {
    if (!lastGoodCache) {
      try {
        lastGoodCache = existsSync(lastGoodFile())
          ? JSON.parse(readFileSync(lastGoodFile(), 'utf8'))
          : {}
      } catch {
        lastGoodCache = {}
      }
    }
    return lastGoodCache?.[f]
  },
  set(f: GeminiFamily, model: string): void {
    if (lastGood.get(f) === model) return
    lastGoodCache = { ...lastGoodCache, [f]: model }
    try {
      writeFileSync(lastGoodFile(), JSON.stringify(lastGoodCache))
    } catch {
      /* not worth failing a call over */
    }
  }
}
const COOL_MS = 10 * 60_000

/** ms until the free tier's daily limits reset (midnight, US Pacific time) */
function untilPacificMidnight(): number {
  const la = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }))
  const since = ((la.getHours() * 60 + la.getMinutes()) * 60 + la.getSeconds()) * 1000
  return 24 * 3600_000 - since + 60_000
}

/**
 * Which models a call uses: `small` = the app's own calls (Flash-Lite first: quick, and a free
 * quota of its own), `chat` = chat pages (Flash first). Each model has its own free-tier quota,
 * so the two don't use each other's up.
 */
export type GeminiFamily = 'small' | 'chat'

/**
 * The models to try, in order: the chosen one first, then the family's own models, then the
 * other family's; ones that were busy (or out of today's quota) go last.
 */
async function candidates(family: GeminiFamily = 'small', chosen?: string): Promise<string[]> {
  const pick = chosen ?? (family === 'small' ? (settings?.().llm?.model ?? '') : '')
  let auto: string[] = []
  try {
    const all = await geminiModels()
    const lite = liteCandidates(all)
    const flash = flashCandidates(all)
    auto = family === 'small' ? [...lite, ...flash] : [...flash, ...lite]
  } catch (err) {
    if (!pick) throw err
  }
  // No pick: the model that answered last in this family goes first (the newest Flash is often
  // overloaded or slow; measured 2026-12: 3.7 / 3.8 timed out while 3.5 / 3.6 took ~1 s).
  const first = pick || lastGood.get(family) || ''
  const list = first ? [first, ...auto.filter((m) => m !== first)] : auto
  if (!list.length) throw new Error('No Gemini Flash model available for this API key')
  const now = Date.now()
  const hot = (m: string): boolean => (cooling.get(m) ?? 0) > now
  return [...list.filter((m) => !hot(m)), ...list.filter(hot)]
}

/** The model the next call will try first. */
export async function geminiModel(family: GeminiFamily = 'small'): Promise<string> {
  return (await candidates(family))[0]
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

let lastProvider: SmallProvider = 'gemini'
/** Who answered the last small call */
export const lastSmallProvider = (): SmallProvider => lastProvider
function using(p: SmallProvider, why: string): void {
  if (p === lastProvider) return
  lastProvider = p
  notify?.(p, why)
}

let opencode: OpenCodeHelper | null = null
function opencodeHelper(): OpenCodeHelper {
  opencode ??= new OpenCodeHelper(
    () => agentCommand('opencode', settings?.().agents.opencode ?? ''),
    () => settings?.().llm.opencodeModel ?? ''
  )
  return opencode
}

/** Stop the OpenCode helper process (app quit). */
export function stopLlmHelpers(): void {
  opencode?.stop()
}

/** A JSON answer wrapped in a code fence (other models like to) → the JSON itself */
const unfence = (t: string): string => t.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1').trim()

/** The conversation as one message, for a fallback that takes a single prompt. */
function flatten(contents: GeminiContent[]): string {
  const text = (c: GeminiContent): string =>
    c.parts
      .map((p) => p.text ?? '')
      .join('')
      .trim()
  if (contents.length === 1) return text(contents[0])
  const earlier = contents
    .slice(0, -1)
    .map((c) => `${c.role === 'user' ? 'User' : 'You'}: ${text(c)}`)
    .join('\n\n')
  return `Earlier in this conversation:\n\n${earlier}\n\nNow answer this:\n\n${text(contents[contents.length - 1])}`
}

/**
 * When Gemini can't answer (no key, quota used up, overloaded): OpenCode's free models through
 * the user's opencode CLI, then the local model if llm-ctl already has one loaded (never
 * started for this: it takes most of the GPU).
 */
async function fallbackComplete(
  system: string,
  contents: GeminiContent[],
  kind: HelperKind,
  o: CompleteOptions,
  cause: unknown
): Promise<string> {
  const why = (cause as Error)?.message ?? String(cause)
  const sys = o.json ? `${system}\n\nOutput only the JSON, no code fence.` : system
  try {
    const r = await opencodeHelper().ask(sys, flatten(contents), 15_000)
    recordHelperUsage({
      kind,
      model: r.model,
      provider: 'opencode',
      costUsd: 0,
      input: 0,
      output: 0,
      cache: 0
    })
    using('opencode', why)
    return o.json ? unfence(r.text) : r.text.trim()
  } catch (err) {
    console.warn('[llm] OpenCode fallback failed:', (err as Error).message)
  }
  const endpoint = settings?.().local.endpoint ?? ''
  const model = endpoint ? await localReadyModel(endpoint) : null
  if (model) {
    try {
      const r = await chatCompletion({
        endpoint,
        model,
        messages: [
          { role: 'system', content: sys },
          ...contents.map((c) =>
            c.role === 'user'
              ? { role: 'user' as const, content: c.parts.map((p) => p.text ?? '').join('') }
              : { role: 'assistant' as const, content: c.parts.map((p) => p.text ?? '').join('') }
          )
        ],
        timeoutMs: 60_000
      })
      recordHelperUsage({ kind, model, provider: 'local', costUsd: 0, ...r.usage })
      using('local', why)
      return o.json ? unfence(r.text) : r.text.trim()
    } catch (err) {
      console.warn('[llm] local fallback failed:', (err as Error).message)
    }
  }
  throw cause
}

/**
 * One small call: system + messages → text. Usage is booked under `kind`. Gemini first (a busy
 * or slow model gets a shorter slice of the time budget and is skipped for a while; the next
 * one is tried), then the fallbacks above when Settings allow.
 */
export async function geminiComplete(
  system: string,
  contents: GeminiContent[],
  kind: HelperKind,
  o: CompleteOptions = {}
): Promise<string> {
  try {
    const { reply, model } = await geminiRun({ system, contents, json: o.json }, o.timeoutMs)
    recordHelperUsage({ kind, model, provider: 'gemini', costUsd: 0, ...reply.usage })
    using('gemini', '')
    return reply.text.trim()
  } catch (err) {
    if (settings?.().llm?.fallback === false) throw err
    return fallbackComplete(system, contents, kind, o, err)
  }
}

/**
 * generateContent with the model fallback: `model` (or the setting) first, other Flash models
 * when it is busy. Returns which model answered.
 */
export async function geminiRun(
  req: Omit<GeminiRequest, 'key' | 'model' | 'timeoutMs'> & {
    model?: string
    family?: GeminiFamily
  },
  timeoutMs = 30_000,
  retried = false
): Promise<{ reply: GeminiReply; model: string }> {
  const key = requireKey()
  const waits: number[] = []
  const all = await candidates(req.family ?? 'small')
  const list = (req.model ? [req.model, ...all.filter((m) => m !== req.model)] : all).slice(0, 3)
  // All of them out of quota or overloaded a moment ago: don't spend the time budget on them.
  if (!retried && list.every((m) => (cooling.get(m) ?? 0) > Date.now()))
    throw new GeminiError('Gemini is out of quota or overloaded right now', 503)
  const deadline = Date.now() + timeoutMs
  let last: unknown = null
  for (let i = 0; i < list.length; i++) {
    const model = list[i]
    const left = deadline - Date.now()
    if (left < 1500) break
    // A model that hangs gets at most 15 s before the next one is tried.
    const slice = Math.floor(
      i < list.length - 1 ? Math.min(left, Math.max(6000, Math.min(15_000, left / 2))) : left
    )
    try {
      const reply = await generate({ ...req, key, model, timeoutMs: slice })
      lastGood.set(req.family ?? 'small', model)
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
      // Today's quota: skip the model until it resets. A per-minute limit says how long it
      // lasts; overload / timeouts get the full cool-down.
      const e = err as { retryMs?: number; daily?: boolean }
      if (e.daily) cooling.set(model, Date.now() + untilPacificMidnight())
      else {
        cooling.set(model, Date.now() + (e.retryMs ?? COOL_MS))
        if (e.retryMs !== undefined) waits.push(e.retryMs)
      }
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
