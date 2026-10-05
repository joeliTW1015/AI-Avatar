import { stageRef } from '../stage/stageRef'
import { useStore } from '../store/store'
import { matchWake, stripWake, wakeLead } from '../../../shared/wake'
import { Mic, toWav } from './mic'
import { SileroStream } from './silero'
import { Vad, type VadFrame } from './vad'
import { handleUtterance } from './talk'

/** The wake word must be in the first seconds of an utterance; that much is sent to Whisper */
const CHECK_S = 2
const CHECK_MAX_S = 2.8
/** Less clearly voiced sound than this is noise, not worth a Whisper pass */
const MIN_VOICED_S = 0.3
/** Pause that ends an utterance while listening for the wake word… */
const ARMED_SILENCE_MS = 700
/** …and after it, while the request is being spoken (same as dictation) */
const REQUEST_SILENCE_MS = 1200
/** Nothing said after the wake word for this long: give up (s) */
const NOTHING_HEARD_S = 8
const MAX_REQUEST_S = 30

/** Live microphone level for the mic button while a request is recorded (0–1) */
export const wakeMeter = { level: 0 }

const errText = (err: unknown): string =>
  String((err as Error)?.message ?? err).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

/**
 * Wake word: the microphone listens for an utterance that starts with "Hey <name>" (Silero VAD
 * cuts the utterances, Whisper reads the first two seconds of each). A hit starts a one-shot
 * dictation of the same utterance — the wake words included, stripped afterwards — which ends
 * after a pause and goes to `handleUtterance` like a talk-mode sentence (active page, or "open a
 * session first"). Utterances that begin while she is speaking are ignored (her own voice).
 */
class WakeLoop {
  private mic = new Mic((f, dt, data) => this.frame(f, dt, data), 0.8)
  private vad = new Vad(ARMED_SILENCE_MS)
  private silero = new SileroStream()
  /** An utterance is being recorded (`mic` take) */
  private seg = false
  private segT = 0
  private checking = false
  private checked = false
  /** The wake word was heard: this utterance is a request */
  private recording = false
  private recT = 0
  /** Something was said after the wake word */
  private heard = false
  private gone = false

  constructor(
    private words: string[],
    private lang: string
  ) {}

  async start(): Promise<void> {
    await this.mic.start()
  }

  stop(): void {
    this.gone = true
    this.mic.stop()
    this.vad.reset()
  }

  /** End the request now and send what was said (button / Ctrl+M). */
  sendNow(): void {
    if (this.recording) void this.finish()
  }

  private frame(f: VadFrame, dt: number, data: Float32Array): void {
    if (this.gone) return
    const out = stageRef.viewer?.speechOutput() ?? { playing: false, rms: 0 }
    // Her own voice is not the user's: no request may start while she speaks.
    const gate = out.playing && !this.recording ? Infinity : 0
    this.silero.push(data, this.mic.sampleRate)
    if (this.silero.ok) {
      this.vad.trackFloor(f.rms, dt)
      for (const p of this.silero.take()) this.handle(this.vad.updateProb(p, f.rms, gate))
    } else this.handle(this.vad.update(f, dt, gate))

    wakeMeter.level = this.recording ? Math.min(1, f.rms * 12) : 0
    if (this.seg) this.segT += dt
    if (this.seg && !this.checked && !this.checking && this.segT >= CHECK_S) {
      if (this.vad.voicedTime >= MIN_VOICED_S) void this.check()
      else this.checked = true
    }
    if (this.recording) {
      this.recT += dt
      if (!this.heard && this.recT > NOTHING_HEARD_S) this.giveUp()
      else if (this.recT > MAX_REQUEST_S) void this.finish()
    }
  }

  private handle(ev: 'start' | 'end' | null): void {
    if (ev === 'start') {
      if (this.recording) this.heard = true
      else if (!this.seg) {
        this.mic.begin(0.8)
        this.seg = true
        this.segT = 0
        this.checked = false
      }
    } else if (ev === 'end') {
      if (this.recording) {
        if (this.heard) void this.finish()
      } else if (this.seg && !this.checked && !this.checking) {
        if (this.vad.voicedTime >= MIN_VOICED_S) void this.check()
        else this.drop()
      } else if (!this.checking) this.drop()
    }
  }

  /** Throw the utterance away (not a wake call). */
  private drop(): void {
    this.mic.end()
    this.seg = false
    this.checked = false
  }

  private async check(): Promise<void> {
    this.checking = true
    const part = this.mic.peek().slice(0, Math.round(CHECK_MAX_S * this.mic.sampleRate))
    let hit: { rest: string } | null = null
    try {
      const { text, conf } = await window.api.wakeCheck(
        toWav(part, this.mic.sampleRate),
        this.lang,
        `Hey ${this.words[0]}.`
      )
      if (matchWake(text, this.words, conf)) hit = wakeLead(text, this.words)
    } catch {
      // The service isn't answering: not a wake call.
    }
    this.checking = false
    this.checked = true
    if (this.gone) return
    if (!hit) {
      // Over, or still going on (the rest of a longer utterance isn't checked again).
      if (!this.vad.speaking) this.drop()
      else {
        this.mic.end()
        this.seg = false
      }
      return
    }
    this.recording = true
    this.recT = 0
    this.heard = hit.rest.trim() !== '' || this.vad.speaking
    this.vad.silenceMs = REQUEST_SILENCE_MS
    useStore.getState().setWake('recording')
    // The pause that ended the utterance during the check was already enough.
    if (this.heard && !this.vad.speaking) void this.finish()
  }

  private reset(): void {
    this.seg = false
    this.checked = false
    this.checking = false
    this.recording = false
    this.heard = false
    this.vad.silenceMs = ARMED_SILENCE_MS
    this.vad.cut()
    wakeMeter.level = 0
  }

  private giveUp(): void {
    this.mic.end()
    this.reset()
    const st = useStore.getState()
    st.setWake('armed')
    st.pushToast({ label: 'NO SPEECH', detail: 'Nothing was heard', tone: 'warn' })
  }

  private async finish(): Promise<void> {
    const samples = this.mic.end()
    this.reset()
    const st = useStore.getState()
    st.setWake('transcribing')
    try {
      const { text } = await window.api.transcribe(toWav(samples, this.mic.sampleRate))
      if (this.gone) return
      const said = stripWake(text, this.words)
      if (said) handleUtterance(said, undefined)
      else st.pushToast({ label: 'NO SPEECH', detail: 'Nothing was heard', tone: 'warn' })
    } catch (err) {
      st.pushToast({ label: 'DICTATION FAILED', detail: errText(err), tone: 'alert' })
    } finally {
      if (!this.gone) useStore.getState().setWake('armed')
    }
  }
}

let loop: WakeLoop | null = null

export function wakeOn(): boolean {
  return loop !== null
}

/** Start listening for "Hey <words[0]>" (any of `words`); no-op when already listening. */
export async function startWake(words: string[], lang: string): Promise<void> {
  if (loop || !words.length) return
  const l = new WakeLoop(words, lang)
  loop = l
  try {
    await l.start()
  } catch {
    if (loop === l) loop = null
    return
  }
  // Stopped while the microphone was opening.
  if (loop !== l) return l.stop()
  useStore.getState().setWake('armed')
}

export function stopWake(): void {
  const l = loop
  loop = null
  l?.stop()
  wakeMeter.level = 0
  useStore.getState().setWake('off')
}

/** Finish the request being spoken after the wake word right now. */
export function wakeStopNow(): void {
  loop?.sendNow()
}
