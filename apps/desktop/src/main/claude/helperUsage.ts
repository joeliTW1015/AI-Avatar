import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk'

/** What a small-model call was for (shown separately in the Usage panel) */
export type HelperKind = 'narrator' | 'memory' | 'dictation' | 'git' | 'study' | 'briefing'

export interface HelperUsage {
  kind: HelperKind
  model: string
  /** Absent = claude (older records) */
  provider?: 'claude' | 'gemini' | 'opencode' | 'local'
  costUsd: number
  input: number
  output: number
  cache: number
}

let sink: ((u: HelperUsage) => void) | null = null
/** total_cost_usd is cumulative per query(); remember each query's last total. */
const lastTotal = new WeakMap<object, number>()

/** Where helper usage goes (the usage log); set once at startup. */
export function setHelperUsageSink(fn: (u: HelperUsage) => void): void {
  sink = fn
}

/** Record one helper call measured elsewhere (Gemini). */
export function recordHelperUsage(u: HelperUsage): void {
  sink?.(u)
}

/** Record one finished helper turn from its result frame. */
export function meterResult(
  kind: HelperKind,
  q: object,
  msg: SDKResultMessage,
  model: string
): void {
  const total = msg.total_cost_usd ?? 0
  const cost = Math.max(0, total - (lastTotal.get(q) ?? 0))
  lastTotal.set(q, total)
  const u = msg.usage
  sink?.({
    kind,
    model,
    costUsd: cost,
    input: u?.input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    cache: (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0)
  })
}
