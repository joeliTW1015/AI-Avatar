import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { AppSettings, ServiceName, ServiceState } from '../shared/types'
import { repoRoot } from './character'

const START_TIMEOUT_MS = 180_000
const LOG_LINES = 200

const DEFS: Record<ServiceName, { script: string; endpoint: (s: AppSettings) => string }> = {
  tts: { script: 'services/tts/start.sh', endpoint: (s) => s.voice.endpoint },
  stt: { script: 'services/stt/start.sh', endpoint: (s) => s.dictation.endpoint }
}

/** The repo checkout the app runs from (services/ lives next to apps/). */
function findRepoRoot(): string | null {
  const dir = repoRoot()
  return existsSync(join(dir, DEFS.tts.script)) ? dir : null
}

function localPort(endpoint: string): number | null {
  try {
    const u = new URL(endpoint)
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return null
    return Number(u.port) || (u.protocol === 'https:' ? 443 : 80)
  } catch {
    return null
  }
}

/** Any HTTP answer means the server is up (GPT-SoVITS returns 404 for "/"). */
async function responds(endpoint: string): Promise<boolean> {
  try {
    await fetch(`${endpoint.replace(/\/$/, '')}/`, { signal: AbortSignal.timeout(1500) })
    return true
  } catch {
    return false
  }
}

interface Proc {
  child: ChildProcess
  log: string[]
}

/**
 * Starts and stops the local voice services (GPT-SoVITS TTS; STT = faster-whisper dictation plus phoneme lip sync) from their
 * start scripts. Only processes this app started are ever stopped.
 */
export class ServiceManager {
  private root = findRepoRoot()
  private procs = new Map<ServiceName, Proc>()
  private state: Record<ServiceName, ServiceState> = {
    tts: { name: 'tts', status: 'stopped', detail: '', owned: false },
    stt: { name: 'stt', status: 'stopped', detail: '', owned: false }
  }
  private waiters = new Map<ServiceName, Promise<boolean>>()

  constructor(
    private settings: () => AppSettings,
    private onChange: (all: ServiceState[], changed: ServiceState) => void
  ) {}

  list(): ServiceState[] {
    return [this.state.tts, this.state.stt]
  }

  logs(name: ServiceName): string {
    return (this.procs.get(name)?.log ?? []).join('\n')
  }

  private set(name: ServiceName, patch: Partial<ServiceState>): void {
    const next = { ...this.state[name], ...patch }
    if (JSON.stringify(next) === JSON.stringify(this.state[name])) return
    this.state[name] = next
    this.onChange(this.list(), next)
  }

  /** Why the app can't manage this service, or null when it can. */
  private unmanagedReason(name: ServiceName): string | null {
    if (!this.root) return 'No services/ folder (not running from the source checkout)'
    if (localPort(DEFS[name].endpoint(this.settings())) === null)
      return "The endpoint is not on this machine, so it can't be managed"
    return null
  }

  /** Check every service once (at startup) and start the ones set to auto-start. */
  async init(): Promise<void> {
    const auto = { ...this.settings().services.autoStart }
    // Phoneme lip sync runs in the speech (STT) service.
    if (this.settings().voice.lipSync === 'phonemes') auto.stt = true
    if (this.settings().services.voiceOff) auto.tts = auto.stt = false
    await Promise.all(
      (['tts', 'stt'] as const).map(async (name) => {
        if (auto[name]) await this.start(name)
        else await this.probe(name)
      })
    )
  }

  /** Refresh the state of a service this app doesn't own. */
  async probe(name: ServiceName): Promise<void> {
    if (this.procs.has(name)) return
    const reason = this.unmanagedReason(name)
    const up = await responds(DEFS[name].endpoint(this.settings()))
    if (up)
      this.set(name, { status: 'external', detail: 'Already running elsewhere', owned: false })
    else if (reason) this.set(name, { status: 'unmanaged', detail: reason, owned: false })
    else this.set(name, { status: 'stopped', detail: '', owned: false })
  }

  /** Start the service (no-op when it already runs) and resolve true once it answers. */
  start(name: ServiceName): Promise<boolean> {
    const pending = this.waiters.get(name)
    if (pending) return pending
    const p = this.doStart(name).finally(() => this.waiters.delete(name))
    this.waiters.set(name, p)
    return p
  }

  /** Make sure a service is reachable, starting it when possible. */
  async ensure(name: ServiceName): Promise<boolean> {
    if (await responds(DEFS[name].endpoint(this.settings()))) return true
    // Switched off by the user (e.g. to keep the VRAM for something else): don't bring it back.
    if (this.settings().services.voiceOff) return false
    return this.start(name)
  }

  /** Stop a service this app started and wait (up to 8 s) for its process to exit. */
  async stopAndWait(name: ServiceName): Promise<void> {
    const proc = this.procs.get(name)
    if (!proc) return
    const gone = new Promise((r) => proc.child.once('exit', r))
    this.stop(name)
    await Promise.race([gone, new Promise((r) => setTimeout(r, 8000))])
  }

  private async doStart(name: ServiceName): Promise<boolean> {
    const endpoint = DEFS[name].endpoint(this.settings())
    if (this.procs.has(name)) return this.state[name].status === 'ready'
    if (await responds(endpoint)) {
      this.set(name, { status: 'external', detail: 'Already running elsewhere', owned: false })
      return true
    }
    const reason = this.unmanagedReason(name)
    if (reason) {
      this.set(name, { status: 'unmanaged', detail: reason, owned: false })
      return false
    }

    const port = localPort(endpoint)!
    // Own process group, so stop() also ends the Python child the script execs into.
    const child = spawn(join(this.root!, DEFS[name].script), [], {
      cwd: this.root!,
      env: { ...process.env, PORT: String(port) },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const proc: Proc = { child, log: [] }
    this.procs.set(name, proc)
    const onData = (buf: Buffer): void => {
      for (const line of buf.toString().split(/\r?\n/)) {
        if (!line.trim()) continue
        proc.log.push(line)
        if (proc.log.length > LOG_LINES) proc.log.shift()
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    let exited = false
    child.on('exit', (code, signal) => {
      exited = true
      if (this.procs.get(name) !== proc) return
      this.procs.delete(name)
      const last = proc.log.at(-1) ?? ''
      this.set(name, {
        status: signal === 'SIGTERM' ? 'stopped' : 'error',
        detail: signal === 'SIGTERM' ? '' : `Exited (${code ?? signal})${last ? `: ${last}` : ''}`,
        owned: false
      })
    })
    this.set(name, { status: 'starting', detail: `Starting (port ${port})`, owned: true })

    const t0 = Date.now()
    while (Date.now() - t0 < START_TIMEOUT_MS) {
      await new Promise((r) => setTimeout(r, 1000))
      if (exited || this.procs.get(name) !== proc) return false
      if (await responds(endpoint)) {
        this.set(name, {
          status: 'ready',
          detail: `Running (started in ${Math.round((Date.now() - t0) / 1000)} s)`,
          owned: true
        })
        return true
      }
    }
    this.set(name, { status: 'error', detail: 'Timed out while starting', owned: true })
    return false
  }

  stop(name: ServiceName): void {
    const proc = this.procs.get(name)
    if (!proc) return
    try {
      process.kill(-proc.child.pid!, 'SIGTERM')
    } catch {
      proc.child.kill('SIGTERM')
    }
  }

  async restart(name: ServiceName): Promise<void> {
    if (this.procs.has(name)) {
      await this.stopAndWait(name)
      // Let an interrupted start loop notice and settle before starting again.
      await this.waiters.get(name)
    }
    await this.start(name)
  }

  /** App quit: stop everything this app started. */
  dispose(): void {
    for (const name of this.procs.keys()) this.stop(name)
  }
}
