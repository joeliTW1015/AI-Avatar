/**
 * The local model through llm-ctl (~/src/LocalAI/llm-ctl): pages that use it hold a reference;
 * the first one starts the model, the last one to let go stops it — but only if this app
 * started it (mode "app"), so a model the user opened from the desktop or phone keeps running.
 */

import { spawn } from 'node:child_process'

const holders = new Map<string, string>() // page id → model id
let started: string | null = null
let stopping: Promise<void> | null = null

const ctl = (endpoint: string): string => endpoint.replace(/\/v1\/?$/, '').replace(/\/+$/, '')

interface Status {
  model: string | null
  mode: string | null
  phase: string
  error: string | null
}

async function status(base: string): Promise<Status> {
  const res = await fetch(`${base}/api/status`, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error(`llm-ctl status HTTP ${res.status}`)
  return (await res.json()) as Status
}

/** The model llm-ctl has loaded and ready right now (null: none, or llm-ctl isn't running) — never starts one. */
export async function localReadyModel(endpoint: string): Promise<string | null> {
  try {
    const st = await status(ctl(endpoint))
    return st.phase === 'ready' ? st.model : null
  } catch {
    return null
  }
}

/**
 * Make sure `model` is loaded (start it in "app" mode if nothing runs) and wait until it is
 * ready. `onPhase` reports progress for the HUD. Throws when llm-ctl isn't reachable.
 */
export async function holdLocal(
  page: string,
  endpoint: string,
  model: string,
  onPhase?: (phase: string) => void
): Promise<void> {
  await stopping
  holders.set(page, model)
  const base = ctl(endpoint)
  let st: Status
  try {
    st = await status(base)
  } catch {
    throw new Error(
      'The local model service (llm-ctl) is not running: systemctl --user start llm-ctl'
    )
  }
  if (st.phase === 'ready' && st.model === model) return
  if (!(st.phase === 'loading' && st.model === model)) {
    // Mark it ours before asking: llm-ctl may answer only once the model is loaded, and a page
    // closed in the meantime must still stop it.
    started = model
    const res = await fetch(`${base}/api/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, mode: 'app' }),
      signal: AbortSignal.timeout(5000)
    }).catch((err: Error) => {
      if (err.name === 'TimeoutError') return null // still loading: follow it below
      throw new Error(`llm-ctl did not take the start request: ${err.message}`)
    })
    if (res && !res.ok) throw new Error(`llm-ctl refused to start ${model} (HTTP ${res.status})`)
  }
  const until = Date.now() + 15 * 60_000
  while (Date.now() < until) {
    // Released while loading (page closed / switched): stop waiting; releaseLocal stops it.
    if (holders.get(page) !== model) return
    st = await status(base)
    onPhase?.(st.phase)
    if (st.phase === 'ready' && st.model === model) return
    if (st.phase === 'error' || st.phase === 'stopped')
      throw new Error(
        st.error ||
          `${model} could not load — usually not enough free VRAM (the voice services and other apps share the GPU). See the llm-ctl log: journalctl --user -u llm-ctl`
      )
    await new Promise((r) => setTimeout(r, 2000))
  }
  throw new Error(`${model} did not finish loading in 15 minutes`)
}

/** A page no longer uses the local model; stop it when nobody does and the app started it. */
export function releaseLocal(page: string, endpoint: string): void {
  if (!holders.delete(page) || holders.size || !started) return
  const model = started
  started = null
  stopping = fetch(`${ctl(endpoint)}/api/stop`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // Only if it is still the model we started, in our mode (the user may have taken it over).
    body: JSON.stringify({ if_mode: 'app', if_model: model }),
    signal: AbortSignal.timeout(180_000)
  })
    .then(() => undefined)
    .catch((err) => console.error('[local-llm] stop failed:', err))
    .finally(() => (stopping = null))
}

/**
 * On quit: let go of everything and stop the model if the app started it. The request goes
 * through a detached curl, because the app may exit before a fetch is sent (and a model in
 * "app" mode is never stopped for idleness).
 */
export function releaseAllLocal(endpoint: string): void {
  holders.clear()
  if (!started) return
  const body = JSON.stringify({ if_mode: 'app', if_model: started })
  started = null
  try {
    spawn(
      'curl',
      [
        '-sf',
        '-m',
        '180',
        '-X',
        'POST',
        `${ctl(endpoint)}/api/stop`,
        '-H',
        'Content-Type: application/json',
        '-d',
        body
      ],
      { detached: true, stdio: 'ignore' }
    ).unref()
  } catch (err) {
    console.error('[local-llm] stop on quit failed:', err)
  }
}
