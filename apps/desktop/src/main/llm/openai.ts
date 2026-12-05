/**
 * OpenAI-compatible chat completions (llama.cpp / vLLM behind llm-ctl, or any /v1 endpoint):
 * non-streaming, with function tools. Used by chat pages whose source is the local model.
 */

export interface OaiToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type OaiContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export type OaiMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | OaiContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: OaiToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

export interface OaiRequest {
  endpoint: string
  model: string
  messages: OaiMessage[]
  tools?: { name: string; description: string; parameters?: Record<string, unknown> }[]
  apiKey?: string
  timeoutMs?: number
  signal?: AbortSignal
}

export interface OaiReply {
  text: string
  toolCalls: OaiToolCall[]
  usage: { input: number; output: number; cache: number }
  finishReason: string
}

/** Thinking models write their reasoning inline; it is never part of the reply. */
const stripThinking = (t: string): string => t.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim()

export async function chatCompletion(req: OaiRequest): Promise<OaiReply> {
  const signals = [AbortSignal.timeout(req.timeoutMs ?? 300_000)]
  if (req.signal) signals.push(req.signal)
  const res = await fetch(`${req.endpoint.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(req.apiKey ? { authorization: `Bearer ${req.apiKey}` } : {})
    },
    body: JSON.stringify({
      model: req.model,
      messages: req.messages,
      ...(req.tools?.length
        ? {
            tools: req.tools.map((t) => ({
              type: 'function',
              function: {
                name: t.name,
                description: t.description,
                parameters: t.parameters ?? { type: 'object', properties: {} }
              }
            }))
          }
        : {}),
      stream: false
    }),
    signal: AbortSignal.any(signals)
  })
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try {
      const j = (await res.json()) as { error?: { message?: string } | string; detail?: string }
      msg = (typeof j.error === 'string' ? j.error : j.error?.message) || j.detail || msg
    } catch {
      /* not JSON */
    }
    throw Object.assign(new Error(msg), { status: res.status })
  }
  const j = (await res.json()) as {
    choices?: {
      message?: { content?: string | null; tool_calls?: OaiToolCall[] }
      finish_reason?: string
    }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number }
  }
  const choice = j.choices?.[0]
  return {
    text: stripThinking(choice?.message?.content ?? ''),
    toolCalls: choice?.message?.tool_calls ?? [],
    usage: {
      input: j.usage?.prompt_tokens ?? 0,
      output: j.usage?.completion_tokens ?? 0,
      cache: 0
    },
    finishReason: choice?.finish_reason ?? ''
  }
}

export async function listOaiModels(
  endpoint: string,
  apiKey?: string
): Promise<{ id: string; name: string }[]> {
  const res = await fetch(`${endpoint.replace(/\/+$/, '')}/models`, {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(5000)
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const j = (await res.json()) as { data?: { id: string; name?: string }[] }
  return (j.data ?? []).map((m) => ({ id: m.id, name: m.name || m.id }))
}
