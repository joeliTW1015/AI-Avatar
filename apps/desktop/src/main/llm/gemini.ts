/**
 * Gemini API (Google AI Studio key) over plain REST — no SDK, so nothing new to bundle.
 * Used for the app's own small-model calls (narrator, memory, translation…) and chat pages.
 */

const BASE = 'https://generativelanguage.googleapis.com/v1beta'

export interface GeminiPart {
  text?: string
  thought?: boolean
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string }
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string }
  inlineData?: { mimeType: string; data: string }
  thoughtSignature?: string
}

export interface GeminiContent {
  role: 'user' | 'model'
  parts: GeminiPart[]
}

export interface GeminiUsage {
  input: number
  output: number
  cache: number
}

export interface GeminiRequest {
  key: string
  model: string
  system?: string
  contents: GeminiContent[]
  /** Ask for JSON output (responseMimeType application/json) */
  json?: boolean
  /** Function declarations for tool use */
  tools?: { name: string; description: string; parameters?: Record<string, unknown> }[]
  /** Add Google Search grounding (built-in tool) */
  googleSearch?: boolean
  /** A thinkingConfig to use (chat effort); default: as little thinking as the model allows */
  thinking?: Record<string, unknown>
  timeoutMs?: number
  signal?: AbortSignal
}

export interface GeminiReply {
  text: string
  parts: GeminiPart[]
  usage: GeminiUsage
  finishReason: string
}

/**
 * Small calls want no thinking (it makes them several times slower), but the knob differs by
 * model generation: older Flash takes thinkingBudget 0, newer ones a thinkingLevel, some neither.
 * Try in this order and remember per model what the API accepted.
 */
const THINKING_OPTIONS: (Record<string, unknown> | undefined)[] = [
  { thinkingBudget: 0 },
  { thinkingLevel: 'minimal' },
  { thinkingLevel: 'low' },
  undefined
]
const thinkingChoice = new Map<string, number>()

export class GeminiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Rate limits: how long the API asks to wait (ms), when it says */
    readonly retryMs?: number,
    /** The free tier's daily request limit for this model is used up (resets at midnight Pacific) */
    readonly daily = false
  ) {
    super(message)
  }
}

function usageOf(u: Record<string, number> | undefined): GeminiUsage {
  const cache = u?.cachedContentTokenCount ?? 0
  return {
    input: Math.max(0, (u?.promptTokenCount ?? 0) - cache),
    output: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
    cache
  }
}

function body(req: GeminiRequest, thinking: Record<string, unknown> | undefined): string {
  const generationConfig: Record<string, unknown> = {}
  if (req.json) generationConfig.responseMimeType = 'application/json'
  if (thinking) generationConfig.thinkingConfig = thinking
  return JSON.stringify({
    ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
    contents: req.contents,
    ...(req.tools?.length || req.googleSearch
      ? {
          tools: [
            ...(req.tools?.length ? [{ functionDeclarations: req.tools }] : []),
            ...(req.googleSearch ? [{ googleSearch: {} }] : [])
          ]
        }
      : {}),
    generationConfig
  })
}

async function post(
  req: GeminiRequest,
  thinking: Record<string, unknown> | undefined
): Promise<Response> {
  const signals = [AbortSignal.timeout(req.timeoutMs ?? 30_000)]
  if (req.signal) signals.push(req.signal)
  return fetch(`${BASE}/models/${encodeURIComponent(req.model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': req.key },
    body: body(req, thinking),
    signal: AbortSignal.any(signals)
  })
}

async function errorOf(res: Response): Promise<GeminiError> {
  let msg = `HTTP ${res.status}`
  let retryMs: number | undefined
  let daily = false
  try {
    const j = (await res.json()) as {
      error?: {
        message?: string
        details?: {
          '@type'?: string
          retryDelay?: string
          violations?: { quotaId?: string; quotaMetric?: string }[]
        }[]
      }
    }
    if (j.error?.message) msg = j.error.message
    const delay = j.error?.details?.find((d) => d['@type']?.endsWith('RetryInfo'))?.retryDelay
    const secs = delay ? parseFloat(delay) : NaN
    if (Number.isFinite(secs)) retryMs = Math.ceil(secs * 1000)
    // QuotaFailure names the limit hit: …PerDay… (until midnight Pacific) or …PerMinute….
    daily = !!j.error?.details?.some((d) =>
      d.violations?.some((v) => /perday/i.test(`${v.quotaId ?? ''}`))
    )
  } catch {
    /* not JSON */
  }
  if (res.status === 429 && msg.length > 120)
    msg = daily
      ? 'Gemini daily limit reached (free tier) for this model'
      : 'Gemini rate limit reached (free tier); try again shortly'
  return new GeminiError(msg, res.status, retryMs, daily)
}

/** One generateContent call. */
export async function generate(req: GeminiRequest): Promise<GeminiReply> {
  // A requested thinking setting first; if the model refuses it, the usual low-thinking list.
  let own = !!req.thinking
  let i = thinkingChoice.get(req.model) ?? 0
  for (;;) {
    const res = await post(req, own ? req.thinking : THINKING_OPTIONS[i])
    if (res.ok) {
      if (!own) thinkingChoice.set(req.model, i)
      const j = (await res.json()) as {
        candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[]
        usageMetadata?: Record<string, number>
        promptFeedback?: { blockReason?: string }
      }
      const cand = j.candidates?.[0]
      const parts = cand?.content?.parts ?? []
      if (!cand && j.promptFeedback?.blockReason)
        throw new GeminiError(`blocked: ${j.promptFeedback.blockReason}`, 400)
      return {
        text: parts
          .filter((p) => !p.thought && typeof p.text === 'string')
          .map((p) => p.text)
          .join(''),
        parts,
        usage: usageOf(j.usageMetadata),
        finishReason: cand?.finishReason ?? ''
      }
    }
    const err = await errorOf(res)
    // A thinking setting this model doesn't take: try the next one.
    // (Some models only say "invalid argument" about it.)
    if (res.status === 400 && /think|invalid argument/i.test(err.message)) {
      if (own) {
        own = false
        continue
      }
      if (i < THINKING_OPTIONS.length - 1) {
        i++
        continue
      }
    }
    throw err
  }
}

export interface GeminiModelInfo {
  id: string
  name: string
  /** It can think (takes a thinking level / budget) */
  thinking?: boolean
}

/** Models this key can call with generateContent. */
export async function listModels(key: string): Promise<GeminiModelInfo[]> {
  const out: GeminiModelInfo[] = []
  let page = ''
  for (let n = 0; n < 10; n++) {
    const res = await fetch(`${BASE}/models?pageSize=200${page ? `&pageToken=${page}` : ''}`, {
      headers: { 'x-goog-api-key': key },
      signal: AbortSignal.timeout(15_000)
    })
    if (!res.ok) throw await errorOf(res)
    const j = (await res.json()) as {
      models?: {
        name: string
        displayName?: string
        supportedGenerationMethods?: string[]
        thinking?: boolean
      }[]
      nextPageToken?: string
    }
    for (const m of j.models ?? []) {
      if (!m.supportedGenerationMethods?.includes('generateContent')) continue
      const id = m.name.replace(/^models\//, '')
      if (!id.startsWith('gemini')) continue
      out.push({ id, name: m.displayName || id, thinking: !!m.thinking })
    }
    if (!j.nextPageToken) break
    page = j.nextPageToken
  }
  return out
}

/**
 * Plain Flash models (no lite/image/audio/live/tts variants), newest first, previews after
 * stable ones of the same version — the fallback order when the chosen model is busy.
 */
export function flashCandidates(models: GeminiModelInfo[]): string[] {
  const plain = models
    .map((m) => m.id)
    .filter(
      (id) => /flash/.test(id) && !/lite|image|audio|live|tts|thinking|exp|embedding/.test(id)
    )
  const version = (id: string): number => Number(id.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0)
  const rank = (id: string): number =>
    version(id) * 10 - (/preview/.test(id) ? 1 : 0) - (/\d{3,}$|-\d{2}-\d{2}/.test(id) ? 0.5 : 0)
  return plain.sort((a, b) => rank(b) - rank(a))
}

/** Flash-Lite models, newest first (the small calls' first choice: quick, and their own quota). */
export function liteCandidates(models: GeminiModelInfo[]): string[] {
  const lite = models
    .map((m) => m.id)
    .filter((id) => /flash-lite/.test(id) && !/image|audio|live|tts|exp|embedding/.test(id))
  const version = (id: string): number => Number(id.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0)
  const rank = (id: string): number =>
    version(id) * 10 - (/preview/.test(id) ? 1 : 0) - (/latest/.test(id) ? 5 : 0)
  return lite.sort((a, b) => rank(b) - rank(a))
}

/** True for errors worth retrying on another model: overloaded, rate-limited, gone, timed out. */
export function isBusy(err: unknown): boolean {
  const e = err as { name?: string; status?: number; message?: string }
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return true
  // 404: the model was retired or isn't offered to this key.
  if (e?.status === 404 || e?.status === 429 || e?.status === 500 || e?.status === 503) return true
  return /high demand|overloaded|unavailable|try again later/i.test(e?.message ?? '')
}

/** The JSON Schema keys Gemini's function declarations accept (an OpenAPI subset). */
const SCHEMA_KEYS = new Set([
  'type',
  'format',
  'description',
  'nullable',
  'enum',
  'properties',
  'required',
  'items',
  'anyOf',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'pattern',
  'title'
])

/**
 * Turn a JSON Schema (zod's output) into what Gemini takes: no `type` arrays (→ `anyOf`, or
 * `nullable` for "x or null"), `const` → `enum`, `oneOf` → `anyOf`, unknown keys dropped.
 */
export function forGemini(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return {}
  const src = schema as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(src)) {
    if (k === 'const') out.enum = [v]
    else if (k === 'oneOf') out.anyOf = (v as unknown[]).map(forGemini)
    else if (k === 'anyOf') out.anyOf = (v as unknown[]).map(forGemini)
    else if (k === 'properties' && v && typeof v === 'object')
      out.properties = Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([p, sub]) => [p, forGemini(sub)])
      )
    else if (k === 'items') out.items = forGemini(v)
    else if (k === 'exclusiveMinimum' && typeof v === 'number') out.minimum = v
    else if (k === 'exclusiveMaximum' && typeof v === 'number') out.maximum = v
    else if (SCHEMA_KEYS.has(k)) out[k] = v
  }
  if (Array.isArray(out.type)) {
    const types = (out.type as string[]).filter((t) => t !== 'null')
    if (types.length < (out.type as string[]).length) out.nullable = true
    if (types.length === 1) out.type = types[0]
    else {
      delete out.type
      out.anyOf = types.map((t) => ({ type: t }))
    }
  }
  if (out.enum && !out.type)
    out.type = typeof (out.enum as unknown[])[0] === 'number' ? 'number' : 'string'
  if (
    Array.isArray(out.anyOf) &&
    (out.anyOf as Record<string, unknown>[]).some((a) => a.type === 'null')
  ) {
    out.anyOf = (out.anyOf as Record<string, unknown>[]).filter((a) => a.type !== 'null')
    out.nullable = true
  }
  return out
}
