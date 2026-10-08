import { createReadStream } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

/** $ per million tokens: Claude Code's baked-in model catalog (the same prices its cost uses) */
interface Prices {
  input: number
  output: number
  write5m: number
  write1h: number
  read: number
}
const tier = (input: number, output: number, read: number): Prices => ({
  input,
  output,
  write5m: input * 1.25,
  write1h: input * 2,
  read
})
const PRICES: [prefix: string, p: Prices][] = [
  ['claude-opus-5-5', tier(4, 20, 0.2)],
  ['claude-opus-5', tier(5, 25, 0.5)],
  ['claude-opus-4-8', tier(5, 25, 0.5)],
  ['claude-opus-4-7', tier(5, 25, 0.5)],
  ['claude-opus-4-6', tier(5, 25, 0.5)],
  ['claude-opus-4-5', tier(5, 25, 0.5)],
  ['claude-opus-4', tier(15, 75, 1.5)],
  ['claude-sonnet-5', tier(2, 10, 0.2)],
  ['claude-sonnet-4', tier(3, 15, 0.3)],
  ['claude-3-7-sonnet', tier(3, 15, 0.3)],
  ['claude-3-5-sonnet', tier(3, 15, 0.3)],
  // Haiku 5.5 charges 5x for prompts over 100k tokens; the short-prompt rate is used here
  ['claude-haiku-5-5', tier(0.1, 0.5, 0.01)],
  ['claude-haiku-4-5', tier(1, 5, 0.1)],
  ['claude-3-5-haiku', tier(0.8, 4, 0.08)],
  ['claude-fable-5-1', tier(10, 50, 0.25)],
  ['claude-fable-5', tier(10, 50, 1)],
  ['claude-mythos-5-1', tier(10, 50, 0.25)],
  ['claude-mythos-5', tier(10, 50, 1)]
]
/** Unknown models are priced like the current Opus */
const FALLBACK = tier(5, 25, 0.5)

const pricesOf = (model: string): Prices =>
  PRICES.find(([p]) => model.replace(/\[.*\]$/, '').startsWith(p))?.[1] ?? FALLBACK

interface Usage {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_creation?: { ephemeral_1h_input_tokens?: number | null } | null
  server_tool_use?: { web_search_requests?: number | null } | null
  inference_geo?: string | null
}

/** A message's cost, the way Claude Code computes it */
export function costOf(model: string, u: Usage): number {
  const p = pricesOf(model)
  const write = u.cache_creation_input_tokens ?? 0
  const write1h = Math.min(u.cache_creation?.ephemeral_1h_input_tokens ?? 0, write)
  const tokens =
    ((u.input_tokens ?? 0) * p.input +
      (u.output_tokens ?? 0) * p.output +
      (u.cache_read_input_tokens ?? 0) * p.read +
      write1h * p.write1h +
      (write - write1h) * p.write5m) /
    1e6
  return (
    tokens * (u.inference_geo === 'us' ? 1.1 : 1) +
    (u.server_tool_use?.web_search_requests ?? 0) * 0.01
  )
}

/**
 * A recorded turn whose cost is impossible for its tokens (more than if every cached token were
 * written at the 1-hour rate): a resumed session's total leaking into its first turn. Returns the
 * cost re-estimated from its tokens (cached ones as reads, the usual case), or null when it's fine.
 */
export function repairedCost(
  model: string,
  costUsd: number,
  input: number,
  output: number,
  cache: number
): number | null {
  const p = pricesOf(model)
  const most = ((input * p.input + output * p.output + cache * p.write1h) / 1e6) * 1.1 + 0.05
  if (costUsd <= most) return null
  return (input * p.input + output * p.output + cache * p.read) / 1e6
}

export interface BackfilledTurn {
  k: 'turn'
  ts: number
  cwd: string
  sessionId: string | null
  model: string
  costUsd: number
  durationMs: number
  input: number
  output: number
  cache: number
  /** Estimated from a transcript, not reported by the SDK */
  bf: 1
}

interface Msg {
  ts: number
  model: string
  cost: number
  input: number
  output: number
  cache: number
}

interface Prompt {
  ts: number
  cwd: string
}

type Line = {
  type?: string
  timestamp?: string
  cwd?: string
  isMeta?: boolean
  isSidechain?: boolean
  requestId?: string
  message?: { id?: string; model?: string; usage?: Usage; content?: unknown }
}

/** A user line that starts a turn: typed text, not a tool result or an injected meta line */
function isPrompt(l: Line): boolean {
  if (l.type !== 'user' || l.isMeta || l.isSidechain) return false
  const c = l.message?.content
  if (typeof c === 'string') return c.trim().length > 0
  return (
    Array.isArray(c) &&
    !c.some((b) => (b as { type?: string })?.type === 'tool_result') &&
    c.some((b) => ['text', 'image'].includes((b as { type?: string })?.type ?? ''))
  )
}

/** Assistant messages (one per message id — streamed copies repeat it) and prompts of one file. */
async function readTranscript(
  file: string,
  msgs: Map<string, Msg>,
  prompts: Prompt[] | null
): Promise<string> {
  let cwd = ''
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
  for await (const raw of rl) {
    if (!raw) continue
    let l: Line
    try {
      l = JSON.parse(raw)
    } catch {
      continue
    }
    const ts = l.timestamp ? Date.parse(l.timestamp) : NaN
    if (!Number.isFinite(ts)) continue
    if (l.cwd) cwd = l.cwd
    if (prompts && isPrompt(l)) prompts.push({ ts, cwd: l.cwd ?? cwd })
    const m = l.message
    if (l.type !== 'assistant' || !m?.usage || !m.model || m.model.startsWith('<')) continue
    const u = m.usage
    // Later copies of a streamed message carry the final usage.
    msgs.set(`${m.id ?? ''}:${l.requestId ?? ts}`, {
      ts,
      model: m.model,
      cost: costOf(m.model, u),
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cache: (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    })
  }
  return cwd
}

/**
 * Turns before `until`, rebuilt from Claude Code's transcripts (~/.claude/projects/<project>/
 * <session>.jsonl, with subagents in <session>/subagents/*.jsonl): each typed prompt starts a
 * turn that collects the cost and tokens of every assistant message (its subagents' too) until
 * the next prompt. Cost is computed from the token counts with Claude Code's price list.
 */
export async function backfillTurns(until: number): Promise<BackfilledTurn[]> {
  const root = join(homedir(), '.claude', 'projects')
  let projects: string[]
  try {
    projects = await readdir(root)
  } catch {
    return []
  }
  const out: BackfilledTurn[] = []
  for (const project of projects) {
    const dir = join(root, project)
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      continue
    }
    for (const name of names.filter((n) => n.endsWith('.jsonl'))) {
      const file = join(dir, name)
      const session = basename(name, '.jsonl')
      const msgs = new Map<string, Msg>()
      const prompts: Prompt[] = []
      const lastCwd = await readTranscript(file, msgs, prompts)
      const subDir = join(dirname(file), session, 'subagents')
      try {
        for (const sub of await readdir(subDir))
          if (sub.endsWith('.jsonl')) await readTranscript(join(subDir, sub), msgs, null)
      } catch {
        // no subagents
      }
      const sorted = [...msgs.values()].sort((a, b) => a.ts - b.ts)
      prompts.sort((a, b) => a.ts - b.ts)
      // Messages before the first prompt (a resumed or compacted start) form their own turn.
      const starts =
        prompts.length && prompts[0].ts <= (sorted[0]?.ts ?? 0)
          ? prompts
          : [{ ts: sorted[0]?.ts ?? 0, cwd: prompts[0]?.cwd ?? lastCwd }, ...prompts]
      for (let i = 0; i < starts.length; i++) {
        const from = starts[i].ts
        const to = starts[i + 1]?.ts ?? Infinity
        const turn = sorted.filter((m) => m.ts >= from && m.ts < to)
        if (!turn.length) continue
        const end = turn[turn.length - 1].ts
        if (end >= until) continue
        const byModel = new Map<string, number>()
        for (const m of turn) byModel.set(m.model, (byModel.get(m.model) ?? 0) + m.cost)
        out.push({
          k: 'turn',
          ts: end,
          cwd: starts[i].cwd || lastCwd,
          sessionId: session,
          model: [...byModel].sort((a, b) => b[1] - a[1])[0][0],
          costUsd: turn.reduce((s, m) => s + m.cost, 0),
          durationMs: Math.max(0, end - from),
          input: turn.reduce((s, m) => s + m.input, 0),
          output: turn.reduce((s, m) => s + m.output, 0),
          cache: turn.reduce((s, m) => s + m.cache, 0),
          bf: 1
        })
      }
    }
  }
  return out.sort((a, b) => a.ts - b.ts)
}
