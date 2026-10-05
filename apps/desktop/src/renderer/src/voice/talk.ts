import { stageRef } from '../stage/stageRef'
import { anyBusy, logOf, useStore } from '../store/store'
import { musicIntent } from './musicIntent'
import { appIntent, runIntent } from './intents'
import { isRisky, matchApproval } from './approval'
import { Mic, toWav } from './mic'
import { SileroStream } from './silero'
import { Vad, type VadFrame } from './vad'

/**
 * Live microphone readings for the talk indicator, updated every audio frame (~43 ms). A plain
 * object instead of store state so the meter can redraw without re-rendering React.
 */
export const talkMeter = {
  /** Microphone level (RMS) */
  rms: 0,
  /** Level that counts as speech right now (higher while she talks; Infinity: can't interrupt) */
  threshold: 0,
  /** Estimated room noise (RMS) */
  floor: 0,
  /** The current frame sounds like a voice */
  voiced: false,
  /** She is talking (speech is gated against her echo) */
  herVoice: false,
  /** Audio frames received since talk mode started */
  frames: 0
}

/** An utterance needs at least this much clearly voiced sound, or it was noise */
const MIN_VOICED_S = 0.3
/** Shorter utterances are taken as noise */
const MIN_UTTERANCE_S = 0.3
/** Talking over the avatar must last this long to stop her (s) */
const BARGE_IN_ONSET = 0.25
/** Her echo must be beaten by this factor before it counts as the user */
const ECHO_MARGIN = 2.5

const errText = (err: unknown): string =>
  String((err as Error)?.message ?? err).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

/**
 * After an utterance ends it is transcribed at once but only sent this long after the cut: if
 * the user starts again in that window (a pause to think), the two parts are joined and sent as
 * one. The transcription usually takes about as long, so this rarely adds any delay.
 */
const HOLD_MS = 600

const concat = (a: Float32Array, b: Float32Array): Float32Array => {
  const out = new Float32Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

/** An utterance that was cut and is being transcribed / held before sending. */
interface Pending {
  samples: Float32Array
  endedAt: number
  cancelled: boolean
}

/**
 * Talk mode: listen, cut an utterance at a pause, transcribe it and send it (or answer a
 * pending permission request with it), then listen again. Speaking over the avatar stops her.
 * Turns itself off after a while without speech. Voice detection is Silero VAD in the STT
 * service when it answers, else the built-in level+voicing detector.
 */
class TalkLoop {
  // Up to 3 s of pre-roll: over her voice the onset is detected late (see `softFor`).
  private mic = new Mic((f, dt, data) => this.frame(f, dt, data), 3)
  private vad = new Vad(1000)
  private silero = new SileroStream()
  /** How loud her own voice comes back through the mic (mic RMS ÷ output RMS), learned */
  private echo = 0.35
  private quietFor = 0
  /** Something like speech that stays under the trigger level ("speak up" hint) */
  private nearMiss = 0
  private lastHintAt = 0
  /**
   * How long the level has been above the ungated speech threshold. While she talks the gate
   * holds detection back; when it finally fires, the utterance reaches back to this onset.
   */
  private softFor = 0
  private softGap = 0
  /** The last utterance, cut but not sent yet (it may still be joined by the next one) */
  private pending: Pending | null = null
  /** Audio of an utterance the current one continues (joined on send) */
  private carry: Float32Array | null = null
  private lastPlaying = false

  /** One-shot listening (an approval in pet mode): utterances only answer the pending request */
  once = false
  /** Called after each utterance is handled */
  onHeard: (() => void) | null = null

  constructor(private target: () => string | undefined) {}

  async start(): Promise<void> {
    await this.mic.start()
  }

  stop(): void {
    this.mic.stop()
    this.vad.reset()
    if (this.pending) this.pending.cancelled = true
    this.pending = null
    this.carry = null
  }

  /** End the utterance being heard now and send it (the user pressed Send). */
  sendNow(): void {
    if (!this.vad.speaking) return
    this.vad.cut()
    this.onEnd(true)
  }

  private frame(f: VadFrame, dt: number, data: Float32Array): void {
    const st = useStore.getState()
    const cfg = st.settings?.voice.talk
    this.vad.silenceMs = cfg?.silenceMs ?? 1000
    const rms = f.rms
    const out = stageRef.viewer?.speechOutput() ?? { playing: false, rms: 0 }

    // Learn her echo while she talks and the user doesn't (outliers are probably the user).
    if (out.playing && !this.vad.speaking && out.rms > 0.01) {
      const r = rms / out.rms
      if (r < this.echo * 3) this.echo += (r - this.echo) * (r > this.echo ? 0.2 : 0.05)
      this.echo = Math.min(3, Math.max(0.02, this.echo))
    }
    const gate = out.playing
      ? cfg?.bargeIn === false
        ? Infinity
        : Math.max(this.vad.floor * 4, this.echo * out.rms * ECHO_MARGIN)
      : 0
    this.lastPlaying = out.playing

    // Track the plain (ungated) onset, tolerating short dips between words.
    if (this.vad.isSpeech(f)) {
      this.softFor += dt + this.softGap
      this.softGap = 0
    } else if (this.softFor > 0) {
      this.softGap += dt
      if (this.softGap > 0.35) this.softFor = this.softGap = 0
    }

    let speechNow = false
    this.silero.push(data, this.mic.sampleRate)
    if (this.silero.ok) {
      // Silero decides; its answers lag ~150 ms, which the pre-roll covers.
      this.vad.trackFloor(rms, dt)
      for (const p of this.silero.take()) {
        const ev = this.vad.updateProb(p, rms, gate, out.playing ? BARGE_IN_ONSET : undefined)
        if (p >= 0.5) speechNow = true
        this.handle(ev)
      }
    } else {
      const ev = this.vad.update(f, dt, gate, out.playing ? BARGE_IN_ONSET : undefined)
      speechNow = this.vad.isSpeech(f, gate)
      this.handle(ev)
    }

    talkMeter.rms = rms
    talkMeter.threshold = this.vad.threshold(gate)
    talkMeter.floor = this.vad.floor
    talkMeter.voiced = speechNow
    talkMeter.frames++
    // A voice-like frame over the noise that stays under the trigger level: say so.
    const nearly =
      !out.playing &&
      !this.vad.speaking &&
      f.voiced > 0.5 &&
      rms > this.vad.floor * 1.5 &&
      rms <= this.vad.threshold()
    this.nearMiss = nearly ? this.nearMiss + dt : 0
    if (this.nearMiss > 0.8 && performance.now() - this.lastHintAt > 10_000) {
      this.lastHintAt = performance.now()
      st.setTalkNote(
        'quiet',
        'I can hear something, but not clearly. Speak a little louder or closer.'
      )
    }

    // Waiting for a reply, or hearing her, isn't idleness.
    const waiting = out.playing || anyBusy(st) || st.talk === 'transcribing' || !!this.pending
    this.quietFor = this.vad.speaking || waiting ? 0 : this.quietFor + dt
    if (this.quietFor > (cfg?.idleOffSec ?? 60)) {
      stopTalk()
      void window.api.talkCue('talkOff')
    }
  }

  private handle(ev: 'start' | 'end' | null): void {
    if (ev === 'start') this.onStart()
    else if (ev === 'end') this.onEnd(false)
  }

  private onStart(): void {
    const st = useStore.getState()
    const held = this.pending
    if (held && !held.cancelled) {
      // Started again before the last part was sent: a pause, not the end. Join them, and take
      // the audio from where the last part was cut so nothing is heard twice.
      held.cancelled = true
      this.pending = null
      this.carry = held.samples
      this.mic.begin(Math.min(3, (performance.now() - held.endedAt) / 1000 + 0.05))
    } else {
      this.carry = null
      this.mic.begin(Math.min(3, Math.max(0.8, this.softFor + 0.4)))
    }
    if (this.lastPlaying) {
      // Barge-in: stop her and drop whatever she had queued.
      stageRef.viewer?.stopSpeaking()
      void window.api.hush()
    }
    st.setTalk('capturing')
  }

  private onEnd(now: boolean): void {
    const st = useStore.getState()
    const part = this.mic.end()
    const samples = this.carry ? concat(this.carry, part) : part
    const joined = !!this.carry
    this.carry = null
    // A burst with hardly any voice in it was noise (a door, a cough, the fan): drop it quietly.
    if (!joined && this.vad.voicedTime < MIN_VOICED_S) {
      if (st.talk !== 'off') st.setTalk('listening')
      return
    }
    if (samples.length < MIN_UTTERANCE_S * this.mic.sampleRate) {
      st.setTalkNote('unclear', 'Too short to catch. Say it again?')
      if (st.talk !== 'off') st.setTalk('listening')
      return
    }
    const pending: Pending = { samples, endedAt: performance.now(), cancelled: false }
    this.pending = pending
    void this.finish(pending, now)
  }

  private async finish(pending: Pending, now: boolean): Promise<void> {
    const st = useStore.getState()
    st.setTalk('transcribing')
    try {
      const transcribed = window.api.transcribe(toWav(pending.samples, this.mic.sampleRate), {
        raw: true,
        beam: 1
      })
      // Hold briefly in case the user goes on (unless they pressed Send).
      const hold = now ? 0 : HOLD_MS - (performance.now() - pending.endedAt)
      const [{ text }] = await Promise.all([
        transcribed,
        new Promise((r) => setTimeout(r, Math.max(0, hold)))
      ])
      if (pending.cancelled) return
      if (this.pending === pending) this.pending = null
      // Listening for one answer: once the request is gone, nothing goes to the chat.
      if (this.once && !useStore.getState().permissions.length) this.onHeard?.()
      else if (text.trim()) {
        handleUtterance(text.trim(), this.target())
        this.onHeard?.()
      } else st.setTalkNote('unclear', "Didn't catch any words. Say it again?")
    } catch (err) {
      if (!pending.cancelled) st.setTalkNote('error', `Transcription failed: ${errText(err)}`)
      if (this.pending === pending) this.pending = null
    } finally {
      const cur = useStore.getState()
      if (cur.talk !== 'off' && !this.vad.speaking) cur.setTalk('listening')
    }
  }
}

/** An utterance either answers the pending permission request or goes to the session. */
export function handleUtterance(text: string, target: string | undefined): void {
  const st = useStore.getState()
  const req = st.permissions[0]
  if (req && st.settings?.voice.talk.voiceApprovals !== false) {
    const plan = req.toolName === 'ExitPlanMode'
    if (req.toolName === 'AskUserQuestion') {
      st.setTalkNote('heard', `${text}  →  answer the question on screen`)
      void window.api.talkCue('needsClick')
      return
    }
    const cwd = logOf(st, req.tab ?? st.activeTab).cwd || st.cwd
    if (!plan && isRisky(req, cwd)) {
      st.setTalkNote('heard', `${text}  →  this one needs a click`)
      void window.api.talkCue('needsClick')
      return
    }
    const answer = matchApproval(text, plan)
    if (!answer) {
      st.setTalkNote('unclear', `“${text}” isn't an answer. Say allow or deny.`)
      void window.api.talkCue('sayAllowOrDeny')
      return
    }
    let label: string
    if (answer.kind === 'plan') {
      if (answer.approve) {
        void window.api.respondPermission(req.reqId, 'allow', { mode: answer.approve })
        st.setMode(answer.approve)
        label = 'Plan approved'
      } else {
        void window.api.respondPermission(req.reqId, 'deny', {
          message: 'Keep planning; the user wants to revise the plan before approving.'
        })
        label = 'Keep planning'
      }
    } else {
      void window.api.respondPermission(req.reqId, answer.decision)
      label = answer.decision
    }
    st.setTalkNote('heard', `${text}  →  ${label}`)
    return
  }
  // Her questionnaire is open: what was said is the answer.
  if (st.question) {
    const q = st.question
    st.setQuestion(null)
    st.setTalkNote('heard', `${text}  →  answer`)
    void window.api.answerQuestion(q.id, text)
    return
  }
  // Quick music commands run here; she would take a few seconds to do the same with her tools.
  const music = musicIntent(text)
  if (music) {
    st.setTalkNote('heard', `${text}  →  music ${music}`)
    void window.api.musicControl(music)
    return
  }
  const app = appIntent(text)
  if (app) {
    st.setTalkNote('heard', `${text}  →  ${app.label}`)
    runIntent(app)
    return
  }
  if (!st.tabs.length) {
    st.setTalkNote('heard', `${text}  →  open a session first`)
    st.pushToast({ label: 'NO SESSION', detail: 'Open a session first, then speak', tone: 'warn' })
    void window.api.talkCue('noSession')
    return
  }
  st.setTalkNote('heard', text)
  void window.api.send(text, undefined, target)
}

let loop: TalkLoop | null = null

export function talkOn(): boolean {
  return loop !== null
}

/** Turn talk mode on; `target` says which page speech goes to (default: the active one). */
export async function startTalk(target: () => string | undefined = () => undefined): Promise<void> {
  if (loop) return
  const st = useStore.getState()
  const l = new TalkLoop(target)
  loop = l
  try {
    await l.start()
  } catch {
    loop = null
    st.pushToast({
      label: 'MIC UNAVAILABLE',
      detail: 'The microphone is not available',
      tone: 'alert'
    })
    return
  }
  st.setTalk('listening')
  talkMeter.frames = 0
  void window.api.setTalkActive(true)
  // A microphone that delivers nothing (blocked, suspended, or another app holds it).
  setTimeout(() => {
    if (loop === l && talkMeter.frames === 0)
      st.setTalkNote(
        'error',
        'The microphone sends no audio. Check the input device and try again.'
      )
  }, 2000)
}

/**
 * Listen for one spoken answer to the pending permission request (pet mode, talk mode off):
 * stops after the request is answered or `ms` without one. Talk mode itself stays off.
 */
export async function listenOnce(ms = 10_000): Promise<void> {
  if (loop) return
  const before = useStore.getState().permissions.length
  if (!before) return
  const l = new TalkLoop(() => undefined)
  l.once = true
  loop = l
  const end = (): void => {
    clearTimeout(timer)
    unsub()
    if (loop === l) stopTalk({ report: false })
  }
  const timer = setTimeout(end, ms)
  // Answered by voice or by a click: stop listening either way.
  const unsub = useStore.subscribe((st) => {
    if (st.permissions.length < before) end()
  })
  try {
    await l.start()
  } catch {
    end()
    loop = null
    return
  }
  useStore.getState().setTalk('listening')
}

/** Turn talk mode off. `report: false` keeps main's "talk wanted" (handing over to the other window). */
export function stopTalk(opts: { report?: boolean } = {}): void {
  loop?.stop()
  loop = null
  useStore.getState().setTalk('off')
  if (opts.report !== false) void window.api.setTalkActive(false)
}

/** Send what is being heard right now instead of waiting for the pause. */
export function talkSendNow(): void {
  loop?.sendNow()
}

export function toggleTalk(target: () => string | undefined = () => undefined): void {
  if (loop) stopTalk()
  else void startTalk(target)
}
