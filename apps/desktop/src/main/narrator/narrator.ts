import { randomUUID } from 'node:crypto'
import type {
  AppSettings,
  AvatarEvent,
  AvatarMotion,
  ClaudeEvent,
  Emotion,
  SessionMode,
  SpokenLine
} from '../../shared/types'
import { parseChatReply } from '../../shared/chatReply'
import { pickLine, type Character } from '../character'
import type { ChloeMemory } from '../memory'
import type { GptSovitsTts } from '../tts/gptSovits'
import { Summarizer, clampText, wantsSubtitle, type Segment } from './summarizer'

const MAX_EXCERPT = 2500
/**
 * Chat replies are spoken whole up to this many words (characters for CJK); the prompt asks
 * for about half, so this only trims a runaway reply at a sentence boundary.
 */
const MAX_CHAT_SPEECH = 140
/** Longest a line waits for the previous one to finish before it speaks anyway. */
const MAX_WAIT_MS = 25_000
/** Rough speaking rate for lines without audio (words per second). */
const WORDS_PER_SEC = 2.6
const IDLE_CHECK_MS = 30_000
/** Never break a silence the avatar itself broke less than this long ago. */
const MIN_REMARK_GAP_MS = 60_000

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const clock = (d = new Date()): string =>
  `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')} on ${WEEKDAYS[d.getDay()]}`

function ago(ms: number): string {
  const min = Math.round(ms / 60_000)
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`
  const h = Math.round(min / 60)
  return h < 48 ? `${h} hour${h === 1 ? '' : 's'}` : `${Math.round(h / 24)} days`
}

const FALLBACK = {
  ok: { speech: 'Done. The results are on screen.', subtitle: '完成了，結果在畫面上。' },
  fail: {
    speech: "That didn't go through. Please check the screen.",
    subtitle: '這次沒有順利完成，請看一下畫面。'
  }
}

interface TurnStats {
  request: string
  tools: Map<string, number>
  toolErrors: number
  lastText: string
}

/**
 * Decides when the avatar speaks and what it says. Cheap canned lines cover in-turn events;
 * the end of a turn gets a model-written summary line.
 */
export class Narrator {
  private summarizer: Summarizer
  private turn: TurnStats | null = null
  private lastSpokeAt = 0
  private sayingSeq = 0
  private busy = false
  /** Last thing the user did (prompt, answer, approval); idle remarks count from here. */
  private lastActivity = Date.now()
  private idleRemarks = 0
  private lastRequest = ''
  private idleTimer: ReturnType<typeof setInterval>
  private chatBusy = false
  /** Chat lines are spoken in order; each waits for the previous one to finish playing. */
  private chatChain: Promise<void> = Promise.resolve()
  /** When the line being played ends (estimated from its audio length). */
  private speakingUntil = 0

  constructor(
    private ch: Character,
    private tts: GptSovitsTts,
    private settings: () => AppSettings,
    private emit: (ev: AvatarEvent) => void,
    /** Whether the user can see the app; unprompted remarks only happen then */
    private isFocused: () => boolean = () => true,
    /** The avatar's own memory of the user: read into every prompt, written with every line */
    private memory: ChloeMemory | null = null
  ) {
    this.summarizer = new Summarizer(ch, settings, () => memory?.promptBlock() ?? '')
    if (settings().narrator.enabled) this.summarizer.prewarm()
    this.idleTimer = setInterval(() => void this.checkIdle(), IDLE_CHECK_MS)
  }

  dispose(): void {
    clearInterval(this.idleTimer)
    this.summarizer.close()
  }

  /** The user did something; restart the idle clock. */
  touch(): void {
    this.lastActivity = Date.now()
    this.idleRemarks = 0
  }

  /** Greet the user as the app opens, like the game's main menu does. */
  async welcome(lastSeenAt: number | null): Promise<void> {
    const n = this.settings().narrator
    if (!n.enabled || !n.speakOn.welcome) return
    this.touch()
    const event = [
      '[Opening] The user just opened this app and you appear on screen to greet them.',
      `It is ${clock()}.`,
      lastSeenAt
        ? `You last worked together ${ago(Date.now() - lastSeenAt)} ago.`
        : 'This is the first time you meet.',
      "Welcome them back the way the game's main menu does; you may mention the time or when you last met, or gently break the fourth wall. Output one line of JSON only."
    ].join('\n')
    // Always open with a smile, whatever the model picked.
    await this.remark(event, 'welcome', 'happy', true)
  }

  private async checkIdle(): Promise<void> {
    const n = this.settings().narrator
    if (!n.enabled || !n.speakOn.idle || this.busy || this.chatBusy || !this.isFocused()) return
    const now = Date.now()
    const wait = n.idleMinutes * 60_000 * 2 ** this.idleRemarks
    if (now - this.lastActivity < wait || now - this.lastSpokeAt < MIN_REMARK_GAP_MS) return
    this.idleRemarks++
    const event = [
      `[Idle] The user has given no instruction for ${ago(now - this.lastActivity)}; the screen rests on you. It is ${clock()}.`,
      `Recent work: ${this.lastRequest.slice(0, 200) || '(none yet)'}`,
      'Say something on your own: care about them, reflect a little on being an android or an AI, or break the fourth wall about the screen, the time, the distance between you.',
      "Don't repeat yourself and don't push them to work. Output one line of JSON only."
    ].join('\n')
    await this.remark(event, 'idle', 'pensive')
  }

  /** A model-written line for a moment with no turn to summarize; canned line as fallback. */
  private async remark(
    event: string,
    fallbackKey: string,
    emotion: Emotion,
    forceEmotion = false
  ): Promise<void> {
    const line = await this.ask(event)
    if (!line) return this.sayCanned(fallbackKey, emotion)
    // A forced emotion (the welcome smile) applies to the opening sentence only.
    const segs = line.segments.map((sg, i) => (forceEmotion && i === 0 ? { ...sg, emotion } : sg))
    await this.saySegments(segs, 'none')
  }

  /** Ask the summarizer, with the latest exchanges attached so every line knows the context. */
  private ask(event: string): ReturnType<Summarizer['summarize']> {
    const recent = this.memory?.recentBlock() ?? ''
    return this.summarizer.summarize(recent ? `${event}\n\n${recent}` : event)
  }

  /** Prompt, model or language changed: the next summary starts a fresh helper session. */
  resetSummarizer(): void {
    this.summarizer.close()
    if (this.settings().narrator.enabled) this.summarizer.prewarm()
  }

  onInterrupt(): void {
    // The interrupt line already covers this turn; skip its end-of-turn summary.
    this.turn = null
    this.sayCanned('interrupt', 'neutral')
  }

  handle(ev: ClaudeEvent): void {
    const n = this.settings().narrator
    switch (ev.t) {
      case 'busy':
        this.busy = ev.busy
        if (!ev.busy) this.touch()
        break

      case 'user':
        this.touch()
        this.memory?.add('user', 'work', ev.text)
        this.lastRequest = ev.text
        this.turn = { request: ev.text, tools: new Map(), toolErrors: 0, lastText: '' }
        if (n.speakOn.ack) this.sayCanned('ack', 'thinking')
        break

      case 'text':
        if (this.turn) this.turn.lastText = ev.text
        break

      case 'tool-use': {
        if (ev.parentId) break
        const t = this.turn
        if (t) t.tools.set(ev.name, (t.tools.get(ev.name) ?? 0) + 1)
        if (n.speakOn.tools && Date.now() - this.lastSpokeAt > n.toolLineGapSec * 1000)
          this.sayCanned(`tool:${ev.name}`, 'neutral')
        break
      }

      case 'tool-result':
        if (ev.isError && this.turn) this.turn.toolErrors++
        break

      case 'permission-request':
        if (!n.speakOn.permission) break
        if (ev.toolName === 'ExitPlanMode') this.sayCanned('plan', 'happy')
        else this.sayCanned('permission', 'surprised')
        break

      case 'result':
        void this.summarizeTurn(ev)
        break

      case 'error':
        this.emit({ t: 'emotion', emotion: 'sad' })
        break
    }
  }

  /** Speak a line now (settings preview). */
  async preview(line: SpokenLine): Promise<boolean> {
    return this.say(line, 'happy', 'none', false, true, 'work', false)
  }

  private async summarizeTurn(ev: Extract<ClaudeEvent, { t: 'result' }>): Promise<void> {
    const t = this.turn
    this.turn = null
    const s = this.settings()
    if (!t || !s.narrator.enabled || !s.narrator.speakOn.summary) return
    const tools = [...t.tools].map(([name, n]) => `${name}×${n}`).join(', ') || 'none'
    const finalText = (ev.text || t.lastText).slice(-MAX_EXCERPT)
    const event = [
      "[Work report] Claude Code just finished a turn. You are not the one doing the work and don't need to do anything; say something to the user in character.",
      `The user's request: ${t.request.slice(0, 500)}`,
      `Tools used: ${tools}; tool errors: ${t.toolErrors}`,
      `Outcome: ${ev.isError ? `failed (${ev.subtype})` : 'done'}, took ${Math.round(ev.durationMs / 1000)} s`,
      `Claude's final reply (excerpt):\n${finalText}`,
      'Output one line of JSON only.'
    ].join('\n')

    this.emit({ t: 'emotion', emotion: 'thinking' })
    const line = await this.ask(event)
    if (line) {
      await this.saySegments(line.segments, line.motion)
    } else {
      await this.say(
        ev.isError ? FALLBACK.fail : FALLBACK.ok,
        ev.isError ? 'sad' : 'happy',
        'none',
        false
      )
    }
  }

  /**
   * Chat mode: the reply itself is what she says. Every finished text block is spoken in order
   * (a short "let me check" before a tool, then the answer); no canned lines or summaries.
   */
  handleChat(ev: ClaudeEvent): void {
    switch (ev.t) {
      case 'busy':
        this.chatBusy = ev.busy
        if (!ev.busy) this.touch()
        break
      case 'user':
        this.touch()
        this.memory?.add('user', 'chat', ev.text)
        this.emit({ t: 'emotion', emotion: 'thinking' })
        break
      case 'text': {
        // Each tagged sentence is spoken on its own, with its own emotion.
        const lang = this.settings().voice.speechLang
        let budget = MAX_CHAT_SPEECH
        for (const seg of parseChatReply(ev.text)) {
          if (budget <= 0) break
          const speech = clampText(seg.speech, lang, budget)
          budget -= speech.split(/\s+/).filter(Boolean).length
          const line = { speech, subtitle: seg.subtitle ?? undefined }
          this.chatChain = this.chatChain.then(async () => {
            await this.say(line, seg.emotion ?? 'neutral', 'none', false, true, 'chat')
          })
        }
        break
      }
      case 'error':
        this.emit({ t: 'emotion', emotion: 'uneasy' })
        break
    }
  }

  /** Speak model-written sentences one after another, each with its own emotion. */
  private async saySegments(segments: Segment[], motion: AvatarMotion): Promise<void> {
    for (const [i, sg] of segments.entries())
      await this.say(sg, sg.emotion, i === 0 ? motion : 'none', false)
  }

  private sayCanned(key: string, emotion: Emotion): void {
    if (!this.settings().narrator.enabled) return
    const line = pickLine(this.ch, key)
    if (line) void this.say(line, emotion, 'none', true)
  }

  private async say(
    line: SpokenLine,
    emotion: Emotion,
    motion: AvatarMotion,
    cacheable: boolean,
    force = false,
    mode: SessionMode = 'work',
    /** Model-written lines go into memory; canned lines and previews don't */
    remember = !cacheable
  ): Promise<boolean> {
    if (!force && !this.settings().narrator.enabled) return false
    // Never cut a line short: canned one-liners are skipped while she is talking, and
    // model-written lines wait for the current one to finish.
    const busyFor = this.speakingUntil - Date.now()
    if (busyFor > 0) {
      if (cacheable) return false
      await new Promise((res) => setTimeout(res, Math.min(busyFor, MAX_WAIT_MS)))
    }
    const seq = ++this.sayingSeq
    this.lastSpokeAt = Date.now()
    if (remember) this.memory?.add('chloe', mode, line.speech)
    // Until audio length is known, assume a normal speaking rate.
    const words = line.speech.split(/\s+/).filter(Boolean).length
    this.speakingUntil = Date.now() + (words / WORDS_PER_SEC) * 1000
    const subtitleNow = (): string | undefined =>
      wantsSubtitle(this.settings()) ? line.subtitle : undefined
    // Streaming: show the subtitle now and play audio as it is generated. Cached lines are
    // already instant, so they keep the one-shot path.
    if (this.settings().voice.streaming && this.tts.enabled && !this.tts.cached(line.speech)) {
      const id = randomUUID()
      this.emit({
        t: 'say',
        id,
        speech: line.speech,
        subtitle: subtitleNow(),
        emotion,
        motion,
        audio: null,
        stream: true
      })
      const started = Date.now()
      let seconds = 0
      const ok = await this.tts.synthesizeStream(
        line.speech,
        (pcm, sampleRate) => {
          seconds += pcm.byteLength / 2 / sampleRate
          this.emit({ t: 'say-chunk', id, pcm, sampleRate })
        },
        () => seq !== this.sayingSeq,
        cacheable
      )
      if (seconds) this.speakingUntil = started + seconds * 1000 + 300
      this.emit({ t: 'say-end', id })
      return ok
    }
    const audio = await this.tts.synthesize(line.speech, cacheable)
    // A newer line started while this one was synthesizing; drop the stale one.
    if (seq !== this.sayingSeq) return false
    // 16-bit mono WAV: bytes after the 44-byte header over (rate × 2).
    if (audio && audio.byteLength > 44) {
      const rate = new DataView(audio).getUint32(24, true) || 32000
      this.speakingUntil = Date.now() + ((audio.byteLength - 44) / 2 / rate) * 1000 + 300
    }
    this.emit({
      t: 'say',
      id: randomUUID(),
      speech: line.speech,
      subtitle: subtitleNow(),
      emotion,
      motion,
      audio
    })
    return audio !== null
  }
}
