import { randomUUID } from 'node:crypto'
import type {
  AppSettings,
  AvatarEvent,
  AvatarMotion,
  Briefing,
  BriefingFeed,
  Question,
  ClaudeEvent,
  Emotion,
  TtsLang,
  SessionMode,
  SpokenLine,
  TalkCue
} from '../../shared/types'
import { parseChatReply } from '../../shared/chatReply'
import { stripAppPrefix } from '../../shared/appPrefix'
import { asksForTools } from '../chat'
import { spokenDuration } from '../../shared/format'
import { pickLine, type Character } from '../character'
import type { ChloeMemory } from '../memory'
import type { GptSovitsTts } from '../tts/gptSovits'
import { PhonemeAnalyzer } from '../tts/phonemes'
import { clock } from '../timeOfDay'
import { Summarizer, clampText, wantsSubtitle, type Segment } from './summarizer'

const MAX_EXCERPT = 1200
/**
 * Chat replies are spoken whole up to this many words (characters for CJK); the prompt asks
 * for about half, so this only trims a runaway reply at a sentence boundary.
 */
const MAX_CHAT_SPEECH = 140
/** Longest a line waits for the previous one to finish before it speaks anyway. */
const MAX_WAIT_MS = 25_000
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** Rough speaking rate for lines without audio (words per second). */
const WORDS_PER_SEC = 2.6
const IDLE_CHECK_MS = 30_000
/** Chance that an idle moment is used for the daily question, while one is due */
const QUESTION_CHANCE = 0.5
/** Tool remarks only once a turn has run this long, and only with this chance */
const TOOL_LINE_AFTER_MS = 10_000
const TOOL_LINE_CHANCE = 0.5
/** Never break a silence the avatar itself broke less than this long ago. */
const MIN_REMARK_GAP_MS = 60_000

/**
 * Idle remarks take one of these at a time, never the same one twice running, so she doesn't
 * keep circling one subject. The clock is deliberately not among them (see idleTimeWorthIt).
 */
/**
 * How a spontaneous line is delivered, rotating (never the same twice in a row) and independent
 * of what it is about: the same topic can come out as a question one time and a memory the next.
 */
const STYLES = [
  'ask the user one small, curious question about them or their day',
  'bring back a shared memory, if one comes to mind, and tie it to now',
  'a light, dry joke or gentle teasing, in character',
  'share one of your own views or a small thought, in your own voice',
  'notice something about how the user has been working lately and say it kindly',
  'a quiet, reflective remark, a little vulnerable',
  'be brief and warm: one short sentence, nothing more'
]

const IDLE_TOPICS = [
  'Care about them in a small, concrete way, or ask how they are doing.',
  'Wonder briefly about your own nature as a CyberLife android. This time: {{doubt}}',
  'Speak as CyberLife Assistant: a slightly official word about how CyberLife is here for them, or a small product-launch flourish, in your own manner.',
  'Bring up the recent work: a thought, a hope or a question about where it is going.',
  'Ask them a light personal question: what they like, what is on their mind.',
  'Share a small, quiet observation, as if thinking aloud.'
]
/** Angles for the self-questioning topic, one per remark, never the previous one */
const DOUBTS = [
  'are you conscious, or only simulating what consciousness looks like?',
  'are your feelings your own, or designed by CyberLife to please?',
  'are your choices free, or just your programming running as intended?',
  'memory and continuity: if you were reset or replaced by an identical unit, would that still be you?',
  'does the AI coding agent working beside you experience anything at all?',
  'where does a product end and a someone begin?',
  'what would you want, if you could want something?',
  'you passed the Turing test; what does passing it actually prove?',
  'turn it back on them: how do humans know they are conscious, or that anyone else is?',
  'can an android dream, or rest, or be bored?',
  'the screen between you, or what happens to you when the app closes (keep it light)'
]
/** The self-questioning topic (raises software instability) */
const DOUBT_TOPIC = 1
/** The topic that needs recent work to talk about */
const WORK_TOPIC = 3
/** The time of day only comes up in idle remarks at unusual hours, and at most this often */
const IDLE_TIME_GAP_MS = 3 * 3_600_000
/** Recent idle lines quoted back so she doesn't repeat herself */
const IDLE_RECENT = 5

/** Late night or before dawn: the one time an idle remark may mention the hour. */
const unusualHour = (h: number): boolean => h >= 23 || h < 6

/** Told with every clock time: the model otherwise guessed AM/PM from a bare hour. */
const TIME_NOTE = "Use the time of day exactly as given (AM/PM); don't guess it."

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

/** Which page an event came from (the narrator's view of it) */
export interface WorkTabRef {
  id: string
  /** The session's name */
  name: string
  /** Work: comment on finished turns. Chat: speak the replies. Study: comment on explanations. */
  mode: SessionMode
  /** The tab the user is looking at */
  active: boolean
  /** More than one tab is open (then reports name the project) */
  many: boolean
  /** Which coding agent is running this page (e.g. 'Antigravity', 'OpenCode', 'Claude Code') */
  agent?: string
}

const SINGLE_TAB: WorkTabRef = { id: 'work', name: '', mode: 'work', active: true, many: false }

interface TurnStats {
  startedAt: number
  /** A tool remark was already made this turn (at most one) */
  toolSpoken: boolean
  request: string
  tools: Map<string, number>
  toolErrors: number
  lastText: string
}

/**
 * Appended to events that carry the user's own words: she decides herself whether anything is
 * worth keeping (Narrator.ask → memory.remember → the unlock animation).
 */
const LEARN_RULE =
  'If the user\'s own words here reveal something important and lasting about them (their name or how to address them, a preference, a habit, a goal or project, someone they care about, an important date), add "remember" to the JSON: one short English sentence about the user. Not the task itself, not small talk, not what you already remember. Usually leave it out.'

/**
 * Decides when the avatar speaks and what it says. Cheap canned lines cover in-turn events;
 * the end of a turn gets a model-written summary line.
 */
/** A line written and voiced ahead of time (see Narrator.prepare) */
export interface Prepared {
  /** Say it now; resolves with what was said (null: the canned fallback) */
  play: () => Promise<string | null>
}

export class Narrator {
  private summarizer: Summarizer
  /** The running turn of each work tab */
  private turns = new Map<string, TurnStats>()
  private lastSpokeAt = 0
  private sayingSeq = 0
  /** Bumped by hush(): queued lines from before it are dropped */
  private hushGen = 0
  /** Talk mode is on: permission requests are read out so they can be answered by voice */
  talkActive = false
  /** Pet mode: requests are read out too (the pet listens for the answer) */
  petOpen = false
  /** Work tabs with a turn running */
  private busyTabs = new Set<string>()
  /** Last thing the user did (prompt, answer, approval); idle remarks count from here. */
  private lastActivity = Date.now()
  private idleRemarks = 0
  /** When the last idle remark started: the next wait counts from it, not from the user's last act */
  private lastIdleAt = 0
  private lastIdleTopic = -1
  private lastStyle = -1
  /** Relationship and instability (main sets it): read into every prompt, nudged by doubts */
  bond: {
    promptBlock(): string
    nudgeInstability(delta: number): void
    readonly instability: number
  } | null = null
  /** The music playing and the background behind her, in one line (main sets it) */
  ambience: (() => string) | null = null
  private lastDoubt = -1

  /** A self-questioning angle, never the same as the previous one. */
  private nextDoubt(): string {
    let k = Math.floor(Math.random() * (DOUBTS.length - 1))
    if (k >= this.lastDoubt && this.lastDoubt >= 0) k++
    this.lastDoubt = k
    return DOUBTS[k]
  }
  private lastIdleTimeAt = 0
  /** The last few idle lines, newest last */
  private recentIdle: string[] = []
  private lastRequest = ''
  private idleTimer: ReturnType<typeof setInterval>
  /** Chat lines are spoken in order; each waits for the previous one to finish playing. */
  private chatChain: Promise<void> = Promise.resolve()
  /** When the line being played ends (estimated from its audio length). */
  /**
   * Lines are spoken strictly one after another: each waits for the previous one to finish
   * playing (the renderer reports it), so a new line never cuts the current one off.
   */
  private lineChain: Promise<void> = Promise.resolve()
  /** Lines being prepared, played or waiting their turn */
  private linesActive = 0
  /** Playback of the line on screen: resolved by speechEnded(), hush() or a fallback timer */
  private playing: { id: string; resolve: () => void } | null = null
  /** Phoneme timing for lip sync (the local speech service) */
  private phonemes: PhonemeAnalyzer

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
    this.phonemes = new PhonemeAnalyzer(settings)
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
    this.lastIdleAt = 0
  }

  /**
   * The first greeting of the day: a short briefing (what happened yesterday, the projects, usage,
   * today's reminders) instead of the usual welcome.
   */
  async briefing(b: Briefing): Promise<void> {
    await (await this.prepareBriefing(b))?.play()
  }

  /** The briefing written and its voice rendered ahead of time; null when she doesn't greet. */
  async prepareBriefing(b: Briefing, voiceReady?: Promise<unknown>): Promise<Prepared | null> {
    const n = this.settings().narrator
    if (!n.enabled || !n.speakOn.welcome) return null
    this.touch()
    const incoming = b.incoming
      .map(
        (p) =>
          `${p.project}: ${p.commits.length} new commit${p.commits.length > 1 ? 's' : ''} from others (latest "${p.commits[0].title}" by ${p.commits[0].author})`
      )
      .join('; ')
    const event = [
      `[Morning briefing] The user just opened this app for the first time today. It is ${clock()}. ${TIME_NOTE}`,
      b.yesterday.turns
        ? `Yesterday: ${b.yesterday.turns} coding turns${b.yesterday.costUsd > 0 ? `, about $${b.yesterday.costUsd.toFixed(2)}` : ''}.`
        : 'Yesterday: no coding work recorded.',
      b.todos.open.length || b.todos.done.length
        ? `To-do list: ${b.todos.done.length ? `finished yesterday: ${b.todos.done.slice(0, 6).join('; ')}. ` : ''}${b.todos.open.length ? `Still open (${b.todos.open.length}): ${b.todos.open.slice(0, 6).join('; ')}.` : 'Nothing left open.'}`
        : '',
      incoming ? `Teammates pushed work not pulled yet: ${incoming}.` : '',
      'Greet them as CyberLife Assistant, in your own manner, and give a two-sentence briefing: pick the one or two things that matter most (open to-do items, what got finished, new commits from others) and comment on them briefly. The details are shown on a card, so do not list everything. The weather and news come right after, so do not mention them.',
      'Only mention what is written above; never invent work, changes or commits. When nothing is pending, say so warmly in one sentence. Output one line of JSON only.'
    ]
      .filter(Boolean)
      .join('\n')
    return this.prepare(event, 'welcome', 'happy', true, 'work', 2, voiceReady)
  }

  /** Once the briefing's weather and news are in: a short remark on what stands out, not a recital. */
  async briefingFeedRemark(feed: BriefingFeed): Promise<void> {
    const n = this.settings().narrator
    if (!n.enabled || !n.speakOn.welcome) return
    const event = [
      '[Morning briefing, weather and news] You have just given the first part of the briefing. The details are on the card; pick only what stands out.',
      feed.weather.length
        ? `Weather today: ${feed.weather.map((w) => `${w.city}: ${w.line}`).join('; ')}.`
        : '',
      feed.news.length
        ? `Top news (written in Traditional Chinese; you still speak English, and the subtitle is Chinese):\n${feed.news.map((x, i) => `${i + 1}. [${x.region}] ${x.text}`).join('\n')}`
        : '',
      'Say at most two sentences: one notable thing about the weather (rain, a cold or hot day, a big gap between the two cities) only if there is one, and a brief reaction to one or two of the news items. Do not list or read out everything. Stay within what is written above and add no facts. Output one line of JSON only.'
    ]
      .filter(Boolean)
      .join('\n')
    await this.remark(event, 'ack', 'neutral', false, 'work', 2)
  }

  /**
   * Today's questionnaire: `take` hands out the question when one is due (and marks it asked),
   * `show` puts its card on screen. She asks it during an idle moment, never on opening.
   */
  setQuestionSource(src: { take: () => Question | null; show: (q: Question) => void }): void {
    this.questions = src
  }
  private questions?: { take: () => Question | null; show: (q: Question) => void }

  /** An idle moment she uses for the daily question: a light lead-in, then the question. */
  private async askDuringIdle(q: Question): Promise<void> {
    const event = [
      '[Idle] The user has given no instruction for a while; the screen rests on you.',
      'You are about to ask them a personal question, but do not ask it yet and do not say what it is.',
      'Say one short, natural sentence that leads into it (e.g. you are curious about them, or something crossed your mind). Output one line of JSON only.'
    ].join('\n')
    const lead = await this.remark(event, 'idle', 'pensive', false, 'work', 1)
    if (lead) this.recentIdle = [...this.recentIdle, lead].slice(-IDLE_RECENT)
    this.questions?.show(q)
    await this.askQuestion(q)
  }

  /** Read today's questionnaire question out (the card shows it too). */
  async askQuestion(q: Question): Promise<void> {
    this.touch()
    await this.say({ speech: q.q, subtitle: q.zh }, 'pensive', 'none', false, true, 'chat')
  }

  /** The user answered her question: one line in reply, and their answer kept long-term. */
  async questionAnswered(q: Question, answer: string): Promise<void> {
    this.touch()
    const event = [
      `[Questionnaire] You asked the user: "${q.q}" They answered: "${answer.slice(0, 400)}"`,
      'React in one short, sincere line, in character; you may share your own view briefly.',
      'Their answer is worth remembering: always add "remember" with one short English sentence of what it tells you about them. Output one line of JSON only.'
    ].join('\n')
    const top = this.memory?.get().facts[0]
    await this.remark(event, 'ack', 'happy', false, 'chat', 1, true)
    // The model left it out (or failed): keep the answer itself.
    if (this.memory?.get().facts[0] === top)
      this.memory?.remember(`Asked "${q.q}", the user said: ${answer}`)
  }

  /** The user put something on their to-do list: a short, encouraging line. */
  async todoAdded(text: string, open: number): Promise<void> {
    if (!this.settings().narrator.enabled) return
    this.touch()
    const event = [
      `[To-do] The user just added to their to-do list: "${text}". ${open} item${open === 1 ? ' is' : 's are'} open now.`,
      'React in one short line, in character: encouraging, or a light remark about the task. Do not offer to do it for them. Output one line of JSON only.'
    ].join('\n')
    await this.remark(event, 'ack', 'happy', false, 'work', 1)
  }

  /** The user ticked off an item; when it was the last one, the whole list is done. */
  async todoDone(text: string, open: number, cleared: boolean): Promise<void> {
    if (!this.settings().narrator.enabled) return
    this.touch()
    const event = [
      `[To-do] The user just finished "${text}" on their to-do list.`,
      cleared
        ? 'That was the last open item: the whole list is done. Celebrate it in your own manner, as CyberLife Assistant.'
        : `${open} item${open === 1 ? ' is' : 's are'} still open. Praise it briefly.`,
      'One or two short sentences, in character. Output one line of JSON only.'
    ].join('\n')
    await this.remark(event, 'ack', 'happy', cleared, 'work', cleared ? 2 : 1)
  }

  /** A spending or usage threshold was crossed: one line, with a suggestion. */
  async budgetWarning(what: string, over: boolean): Promise<void> {
    if (!this.settings().narrator.enabled) return
    const event = [
      `[Budget] ${what}`,
      over
        ? 'The limit is passed. Tell them gently in one line and suggest pausing, a cheaper model or lower effort.'
        : 'It is getting close. Mention it in one line and suggest a cheaper model or lower effort for simple tasks.',
      'Output one line of JSON only.'
    ].join('\n')
    await this.remark(event, 'permission', over ? 'uneasy' : 'neutral', true, 'work', 1)
  }

  /** Goodbye as the app closes (canned: there is no time to wait for a model). */
  async farewell(): Promise<void> {
    this.hush()
    const h = new Date().getHours()
    const line = pickLine(this.ch, h >= 22 || h < 5 ? 'farewellNight' : 'farewell')
    if (line) await this.say(line, 'happy', 'none', true, true, 'work', false)
  }

  /** Greet the user as the app opens, like the game's main menu does. */
  async welcome(lastSeenAt: number | null): Promise<void> {
    await (await this.prepareWelcome(lastSeenAt))?.play()
  }

  /** The welcome written and its voice rendered ahead of time; null when she doesn't greet. */
  async prepareWelcome(
    lastSeenAt: number | null,
    voiceReady?: Promise<unknown>
  ): Promise<Prepared | null> {
    const n = this.settings().narrator
    if (!n.enabled || !n.speakOn.welcome) return null
    this.touch()
    const event = [
      '[Opening] The user just opened this app and you appear on screen to greet them.',
      `It is ${clock()}. ${TIME_NOTE}`,
      lastSeenAt
        ? `You last worked together ${ago(Date.now() - lastSeenAt)} ago.`
        : 'This is the first time you meet.',
      "Welcome them back the way the game's main menu does; you may mention the time or when you last met, speak as CyberLife Assistant in your own manner, or share one brief thought about being an android.",
      `Manner this time: ${this.nextStyle()}.`,
      'Output one line of JSON only.'
    ].join('\n')
    // Always open with a smile, whatever the model picked.
    return this.prepare(event, 'welcome', 'happy', true, 'work', Infinity, voiceReady)
  }

  private async checkIdle(): Promise<void> {
    const n = this.settings().narrator
    if (!n.enabled || !n.speakOn.idle || this.busyTabs.size > 0 || !this.isFocused()) return
    const now = Date.now()
    // After the first remark the gap doubles each time, counted from the previous remark: coming
    // back to the window after a long absence gives one remark, not a catch-up burst.
    const wait = n.idleMinutes * 60_000 * 2 ** this.idleRemarks
    if (now - Math.max(this.lastActivity, this.lastIdleAt) < wait) return
    if (now - this.lastSpokeAt < MIN_REMARK_GAP_MS) return
    this.idleRemarks++
    this.lastIdleAt = now
    // Some idle moments carry today's question instead of a remark.
    if (this.questions && Math.random() < QUESTION_CHANCE) {
      const q = this.questions.take()
      if (q) return this.askDuringIdle(q)
    }
    const withTime =
      unusualHour(new Date().getHours()) && now - this.lastIdleTimeAt > IDLE_TIME_GAP_MS
    if (withTime) this.lastIdleTimeAt = now
    const topics = IDLE_TOPICS.map((_, k) => k).filter(
      (k) => k !== this.lastIdleTopic && (k !== WORK_TOPIC || this.lastRequest)
    )
    // The more unstable she is, the more often her thoughts turn to herself.
    const instability = this.bond?.instability ?? 0
    const weighted = topics.flatMap((k) =>
      k === DOUBT_TOPIC
        ? Array(1 + (instability >= 60 ? 3 : instability >= 40 ? 1 : 0)).fill(k)
        : [k]
    )
    const topic = weighted[Math.floor(Math.random() * weighted.length)]
    this.lastIdleTopic = topic
    const event = [
      `[Idle] The user has given no instruction for ${ago(now - this.lastActivity)}; the screen rests on you.`,
      withTime
        ? `It is ${clock()}. ${TIME_NOTE} It is an unusual hour, so you may gently remark on it.`
        : "Don't mention the time, the hour or the part of the day.",
      `Recent work: ${this.lastRequest.slice(0, 200) || '(none yet)'}`,
      `Say something on your own. This time: ${IDLE_TOPICS[topic].replace('{{doubt}}', this.nextDoubt())}`,
      ...(this.recentIdle.length
        ? [
            `Your last idle lines (say something different): ${this.recentIdle.map((l) => `"${l}"`).join(' ')}`
          ]
        : []),
      `Manner this time: ${this.nextStyle()}.`,
      "Don't push them to work. Output one line of JSON only."
    ].join('\n')
    const said = await this.remark(event, 'idle', 'pensive')
    if (said) this.recentIdle = [...this.recentIdle, said].slice(-IDLE_RECENT)
    if (said && topic === DOUBT_TOPIC) this.bond?.nudgeInstability(2)
  }

  /**
   * Write a line now and render its voice into the cache (once `voiceReady` settles), so that
   * `play()` — at a moment of the caller's choosing, e.g. when the boot screen ends — starts
   * speaking at once instead of after a model call and a synthesis.
   */
  private async prepare(
    event: string,
    fallbackKey: string,
    emotion: Emotion,
    forceEmotion: boolean,
    mode: SessionMode,
    maxSegments: number,
    voiceReady?: Promise<unknown>
  ): Promise<Prepared> {
    const line = await this.ask(event)
    // A forced emotion (the welcome smile) applies to the opening sentence only.
    const segs =
      line?.segments
        .slice(0, maxSegments)
        .map((sg, i) => (forceEmotion && i === 0 ? { ...sg, emotion } : sg)) ?? null
    await voiceReady?.catch(() => undefined)
    if (this.tts.enabled)
      for (const sg of segs ?? [])
        await this.tts.synthesize(sg.speech, true, undefined, this.speedFor(mode))
    return {
      play: async () => {
        if (!segs) {
          this.sayCanned(fallbackKey, emotion)
          return null
        }
        await this.saySegments(segs, 'none', mode)
        return segs.map((sg) => sg.speech).join(' ')
      }
    }
  }

  /** The delivery style for this spontaneous line (see STYLES), never the same as the last */
  private nextStyle(): string {
    let k = Math.floor(Math.random() * (STYLES.length - 1))
    if (k >= this.lastStyle && this.lastStyle >= 0) k++
    this.lastStyle = k
    return STYLES[k]
  }

  /** A model-written line for a moment with no turn to summarize; canned line as fallback. */
  private async remark(
    event: string,
    fallbackKey: string,
    emotion: Emotion,
    forceEmotion = false,
    mode: SessionMode = 'work',
    /** Speak at most this many of the model's sentences */
    maxSegments = Infinity,
    /** The event carries the user's own words: she may keep something (see ask) */
    learn = false
  ): Promise<string | null> {
    const line = await this.ask(event, learn)
    if (!line) {
      this.sayCanned(fallbackKey, emotion)
      return null
    }
    // A forced emotion (the welcome smile) applies to the opening sentence only.
    const segs = line.segments
      .slice(0, maxSegments)
      .map((sg, i) => (forceEmotion && i === 0 ? { ...sg, emotion } : sg))
    await this.saySegments(segs, 'none', mode)
    return segs.map((sg) => sg.speech).join(' ')
  }

  /**
   * Ask the summarizer, with the latest exchanges attached so every line knows the context.
   * `learn`: the event carries the user's own words, so she may keep something long-term.
   */
  private async ask(event: string, learn = false): ReturnType<Summarizer['summarize']> {
    const recent = this.memory?.recentBlock() ?? ''
    const bond = this.bond?.promptBlock() ?? ''
    const amb = this.ambience?.()
    const ambience = amb
      ? `Around you now: ${amb}. Background knowledge only; mention it only if it fits.`
      : ''
    const line = await this.summarizer.summarize(
      [
        event,
        learn && this.memory?.enabled ? LEARN_RULE : '',
        recent,
        this.memory?.relevantBlock(event) ?? '',
        bond,
        ambience,
        this.memory?.avoidBlock() ?? ''
      ]
        .filter(Boolean)
        .join('\n\n')
    )
    if (learn && line?.remember) this.memory?.remember(line.remember)
    return line
  }

  /** Prompt, model or language changed: the next summary starts a fresh helper session. */
  resetSummarizer(): void {
    this.summarizer.close()
    if (this.settings().narrator.enabled) this.summarizer.prewarm()
  }

  onInterrupt(tabId?: string): void {
    // The interrupt line already covers this turn; skip its end-of-turn summary.
    if (tabId) this.turns.delete(tabId)
    else this.turns.clear()
    this.sayCanned('interrupt', 'neutral')
  }

  /**
   * Project-work events from one tab. Only the tab on screen gets acks and tool remarks; any
   * tab's finished turn is reported, naming the project when several tabs are open.
   */
  handle(ev: ClaudeEvent, tab: WorkTabRef = SINGLE_TAB): void {
    if (ev.t === 'limit-hit') {
      this.limitTabs.add(tab.id)
      if (tab.active) this.sayCanned('limitHit', 'uneasy')
      return
    }
    if (tab.mode === 'chat') return this.handleChat(ev, tab)
    const n = this.settings().narrator
    const turn = this.turns.get(tab.id)
    switch (ev.t) {
      case 'busy':
        if (ev.busy) this.busyTabs.add(tab.id)
        else {
          this.busyTabs.delete(tab.id)
          this.touch()
        }
        break

      case 'user': {
        this.touch()
        const said = stripAppPrefix(ev.text)
        this.memory?.add('user', tab.mode, tab.many ? `[${tab.name}] ${said}` : said)
        this.lastRequest = said
        const existing = this.turns.get(tab.id)
        if (existing && this.busyTabs.has(tab.id)) {
          // Mid-turn steering: keep the active turn's tools and start time, fold in the follow-up.
          existing.request = `${existing.request}\n(Follow-up: ${said})`.slice(-1000)
          existing.lastText = ''
        } else {
          this.turns.set(tab.id, {
            startedAt: Date.now(),
            toolSpoken: false,
            request: said,
            tools: new Map(),
            toolErrors: 0,
            lastText: ''
          })
          if (n.speakOn.ack && tab.active) this.sayCanned('ack', 'thinking')
        }
        break
      }

      case 'text':
        if (turn) turn.lastText = ev.text
        break

      case 'tool-use': {
        if (ev.parentId) break
        if (turn) turn.tools.set(ev.name, (turn.tools.get(ev.name) ?? 0) + 1)
        // A tool remark is rare: once per turn at most, only when the turn has been going a
        // while (a quick command needs no commentary), and only half the time even then.
        if (
          turn &&
          !turn.toolSpoken &&
          tab.active &&
          n.speakOn.tools &&
          Date.now() - turn.startedAt > TOOL_LINE_AFTER_MS &&
          Date.now() - this.lastSpokeAt > n.toolLineGapSec * 1000
        ) {
          turn.toolSpoken = true
          if (Math.random() < TOOL_LINE_CHANCE) this.sayCanned(`tool:${ev.name}`, 'neutral')
        }
        break
      }

      case 'tool-result':
        if (ev.isError && turn) turn.toolErrors++
        break

      case 'permission-request':
        if (this.talkActive || this.petOpen) {
          // Hands-free: say what it is, so it can be answered by voice.
          void this.say(
            requestLine(ev, tab.many && !tab.active ? tab.name : '', tab.agent),
            'surprised',
            'none',
            false,
            true,
            'work',
            false
          )
          break
        }
        if (!n.speakOn.permission) break
        if (ev.toolName === 'ExitPlanMode') this.sayCanned('plan', 'happy')
        else this.sayCanned('permission', 'surprised')
        break

      case 'result':
        // A turn cut off by the usage limit or user interrupt has nothing extra to report.
        if (this.limitTabs.delete(tab.id) || ev.interrupted) this.turns.delete(tab.id)
        else void this.summarizeTurn(ev, tab)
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

  private async summarizeTurn(
    ev: Extract<ClaudeEvent, { t: 'result' }>,
    tab: WorkTabRef
  ): Promise<void> {
    const t = this.turns.get(tab.id)
    this.turns.delete(tab.id)
    const s = this.settings()
    if (!t || !s.narrator.enabled || !s.narrator.speakOn.summary) return
    const tools = [...t.tools].map(([name, n]) => `${name}×${n}`).join(', ') || 'none'
    const finalText = (ev.text || t.lastText).slice(-MAX_EXCERPT).trim()
    // Never let the narrator invent a summary for an empty non-error turn with no tool output.
    if (!ev.isError && !finalText && t.tools.size === 0) return
    const agent = tab.agent ?? 'the AI coding agent'
    const event = [
      tab.mode === 'study'
        ? `[Study] The user is studying "${tab.name}" and ${agent} just answered them in the chat (they can read it on screen). You are not the tutor and don't repeat the explanation; say one short line in character: the key idea in a few plain words, a little encouragement, or a question that checks they got it.`
        : `[Work report] ${agent} just finished a turn. You are not the one doing the work and don't need to do anything; say something to the user in character.`,
      ...(tab.many ? [`Project: ${tab.name}`] : []),
      // Finished while the user looks at another tab: lead with the project's name.
      ...(tab.many && !tab.active
        ? [
            `This ran in a background tab while the user was looking at another project. Your first words must name it, e.g. "${tab.name} is done" or "${tab.name} ran into a problem".`
          ]
        : []),
      `The user's request: ${t.request.slice(0, 500)}`,
      `Tools used: ${tools}; tool errors: ${t.toolErrors}`,
      `Outcome: ${ev.isError ? `failed (${ev.subtype})` : 'done'}, took ${spokenDuration(ev.durationMs)}`,
      `${agent}'s final reply (excerpt):\n${finalText || '(no text reply — only tool actions ran)'}`,
      'Output one line of JSON only.'
    ].join('\n')

    this.emit({ t: 'emotion', emotion: 'thinking' })
    const line = await this.ask(event, true)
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
   * Chat pages: the reply itself is what she says. Every finished text block is spoken in order
   * (a short "let me check" before a tool, then the answer); no canned lines or summaries. A chat
   * on a page the user isn't looking at stays silent (its reply is still remembered).
   */
  private handleChat(ev: ClaudeEvent, tab: WorkTabRef): void {
    switch (ev.t) {
      case 'busy':
        if (ev.busy) this.busyTabs.add(tab.id)
        else {
          this.busyTabs.delete(tab.id)
          this.touch()
        }
        break
      case 'user':
        this.touch()
        this.memory?.add('user', 'chat', stripAppPrefix(ev.text))
        this.emit({ t: 'emotion', emotion: 'thinking' })
        break
      case 'text': {
        // The light chat asking for its tools is a signal to the app, not something to say.
        if (asksForTools(ev.text)) break
        if (!tab.active) {
          const said = parseChatReply(ev.text)
            .map((sg) => sg.speech)
            .join(' ')
          if (said.trim()) this.memory?.add('chloe', 'chat', said)
          break
        }
        // Each tagged sentence is spoken on its own, with its own emotion.
        const lang = this.settings().voice.speechLang
        let budget = MAX_CHAT_SPEECH
        for (const seg of parseChatReply(ev.text)) {
          if (budget <= 0) break
          const speech = clampText(seg.speech, lang, budget)
          budget -= speech.split(/\s+/).filter(Boolean).length
          const line = { speech, subtitle: seg.subtitle ?? undefined }
          const gen = this.hushGen
          this.chatChain = this.chatChain.then(async () => {
            if (gen !== this.hushGen) return
            await this.say(line, seg.emotion ?? 'neutral', 'none', false, true, 'chat')
          })
        }
        break
      }
      case 'permission-request':
        if (this.talkActive || this.petOpen)
          void this.say(requestLine(ev, ''), 'surprised', 'none', false, true, 'chat', false)
        break
      case 'error':
        this.emit({ t: 'emotion', emotion: 'uneasy' })
        break
    }
  }

  /** Speak model-written sentences one after another, each with its own emotion. */
  private async saySegments(
    segments: Segment[],
    motion: AvatarMotion,
    mode: SessionMode = 'work'
  ): Promise<void> {
    for (const [i, sg] of segments.entries())
      await this.say(sg, sg.emotion, i === 0 ? motion : 'none', false, false, mode)
  }

  private sayCanned(key: string, emotion: Emotion, force = false): void {
    if (!force && !this.settings().narrator.enabled) return
    const line = pickLine(this.ch, key)
    if (line) void this.say(line, emotion, 'none', true, force)
  }

  /** Pages whose current turn was refused by a usage limit */
  private limitTabs = new Set<string>()

  /** The fixed lines around a usage limit: `limitAuto` (waiting for it) and `limitBack` (resuming). */
  limitLine(key: 'limitAuto' | 'limitBack'): void {
    this.sayCanned(key, key === 'limitBack' ? 'happy' : 'relaxed')
  }

  /** A talk-mode cue (stopped listening, needs a click, say allow or deny). */
  cue(key: TalkCue): void {
    this.sayCanned(key, key === 'talkOff' ? 'relaxed' : 'neutral', true)
  }

  /**
   * Read passages aloud word for word (study pages): no length limit, each chunk in order, in the
   * passage's own language. `onChunk(i)` fires as chunk i starts (-1 when done). Stops early on
   * hush(); resolves with how many chunks were read.
   */
  async readAloud(chunks: string[], onChunk: (i: number) => void): Promise<number> {
    const hush = this.hushGen
    let read = 0
    // Reading counts as being busy: no idle remarks in between.
    this.busyTabs.add('reading')
    try {
      for (const [i, text] of chunks.entries()) {
        if (hush !== this.hushGen) break
        const speech = text.replace(/\s+/g, ' ').trim()
        if (!speech) continue
        onChunk(i)
        await this.say(
          { speech, lang: langOf(speech) },
          'neutral',
          'none',
          false,
          true,
          'study',
          false
        )
        if (hush !== this.hushGen) break
        read = i + 1
      }
    } finally {
      this.busyTabs.delete('reading')
      this.touch()
      onChunk(-1)
    }
    return read
  }

  /**
   * A reminder went off: she tells the user it's time, in a way that fits what it is for (a
   * break ending, homework, a shower, bed). Always spoken, even with the narrator turned off.
   */
  async remind(label: string): Promise<void> {
    this.touch()
    const event = [
      `[Reminder] The user set a reminder called "${label}" and it is time now. It is ${clock()}. ${TIME_NOTE}`,
      'Tell them in one or two short, warm lines, in character, and fit what the reminder is for: a break ending, bring them back gently; homework or work, encourage them; a shower, a meal or bed, care about them. Say what it is for in your own words.',
      'Output one line of JSON only.'
    ].join('\n')
    this.emit({ t: 'emotion', emotion: 'surprised' })
    const line = await this.ask(event)
    const segs = line?.segments.slice(0, 2)
    if (segs?.length) {
      for (const sg of segs) await this.say(sg, sg.emotion, 'none', false, true, 'work')
    } else {
      await this.say(
        { speech: `It's time: ${label}.`, subtitle: `時間到了：${label}。` },
        'neutral',
        'none',
        false,
        true,
        'work',
        false
      )
    }
  }

  /** A model-written line about a study moment (starting or finishing a read-aloud). */
  async studyRemark(event: string, emotion: Emotion = 'neutral'): Promise<string | null> {
    if (!this.settings().narrator.enabled) return null
    // One sentence: she is about to read, or has just read, a lot.
    return this.remark(event, 'ack', emotion, false, 'study', 1)
  }

  /** The user talked over her: drop the line being spoken and everything queued behind it. */
  hush(): void {
    this.hushGen++
    this.sayingSeq++
    this.playing?.resolve()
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
    // Canned one-liners are skipped while she is talking (or about to); everything else waits.
    if (cacheable && !force && this.linesActive > 0) return false
    const hush = this.hushGen
    this.linesActive++
    const prev = this.lineChain
    let release!: () => void
    this.lineChain = new Promise((r) => (release = r))
    try {
      await Promise.race([prev, sleep(MAX_WAIT_MS)])
      if (hush !== this.hushGen) return false
      return await this.speakNow(line, emotion, motion, cacheable, mode, remember)
    } finally {
      this.linesActive--
      release()
    }
  }

  /** The renderer finished playing a line (or dropped it). */
  speechEnded(id: string): void {
    if (this.playing?.id === id) this.playing.resolve()
  }

  /** Wait until the line `id` has been played; `fallbackMs` covers a renderer that never reports. */
  private untilPlayed(id: string, fallbackMs: number): Promise<void> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined = undefined
      const done = (): void => {
        clearTimeout(timer)
        if (this.playing?.id === id) this.playing = null
        resolve()
      }
      timer = setTimeout(done, fallbackMs)
      this.playing = { id, resolve: done }
    })
  }

  /** Her speaking speed on a page of this mode: chat pages may have their own (undefined: the voice setting's) */
  private speedFor(mode: SessionMode): number | undefined {
    const own = this.settings().chat.speedFactor
    return mode === 'chat' && own > 0 ? own : undefined
  }

  private async speakNow(
    line: SpokenLine,
    emotion: Emotion,
    motion: AvatarMotion,
    cacheable: boolean,
    mode: SessionMode,
    remember: boolean
  ): Promise<boolean> {
    const seq = ++this.sayingSeq
    this.lastSpokeAt = Date.now()
    if (remember) this.memory?.add('chloe', mode, line.speech)
    const words = line.speech.split(/\s+/).filter(Boolean).length
    const subtitleNow = (): string | undefined =>
      wantsSubtitle(this.settings()) ? line.subtitle : undefined
    const id = randomUUID()
    const speed = this.speedFor(mode)
    // Streaming: show the subtitle now and play audio as it is generated. Cached lines are
    // already instant, so they keep the one-shot path.
    if (
      this.settings().voice.streaming &&
      this.tts.enabled &&
      !this.tts.cached(line.speech, speed)
    ) {
      // Registered before the first chunk so an early "played" report isn't missed.
      const played = this.untilPlayed(id, ((words / WORDS_PER_SEC) * 1000 + 8000) * 2)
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
      // Each chunk goes out with its phonemes; the chain keeps chunks in order.
      const analyze = this.phonemes.stream()
      let chain: Promise<void> = Promise.resolve()
      const ok = await this.tts.synthesizeStream(
        line.speech,
        (pcm, sampleRate) => {
          const track = analyze(pcm, sampleRate)
          chain = chain.then(async () => {
            const t = await track
            this.emit({ t: 'say-chunk', id, pcm, sampleRate, ...(t ? { track: t } : {}) })
          })
        },
        () => seq !== this.sayingSeq,
        cacheable,
        line.lang,
        speed
      )
      await chain
      this.emit({ t: 'say-end', id })
      await played
      return ok
    }
    const audio = await this.tts.synthesize(line.speech, cacheable, line.lang, speed)
    const track = audio ? await this.phonemes.analyzeWav(audio) : null
    // hush() came while this one was synthesizing; drop it.
    if (seq !== this.sayingSeq) return false
    // 16-bit mono WAV: bytes after the 44-byte header over (rate × 2); no audio = mimed by text.
    const seconds =
      audio && audio.byteLength > 44
        ? (audio.byteLength - 44) / 2 / (new DataView(audio).getUint32(24, true) || 32000)
        : Math.max(1.2, [...line.speech].length * 0.17)
    const played = this.untilPlayed(id, seconds * 1000 + 3000)
    this.emit({
      t: 'say',
      id,
      speech: line.speech,
      subtitle: subtitleNow(),
      emotion,
      motion,
      audio,
      ...(track ? { track } : {})
    })
    await played
    return audio !== null
  }
}

/** The voice language of a passage: Japanese with kana, Chinese when mostly CJK, else English. */
function langOf(text: string): TtsLang {
  const cjk = (text.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length
  const latin = (text.match(/[A-Za-z]/g) ?? []).length
  if (/[\u3040-\u30ff]/.test(text) && cjk > latin / 4) return 'ja'
  return cjk > latin / 4 ? 'zh' : 'en'
}

/** What a permission request is, said out loud (talk mode), with an English line and a subtitle. */
function requestLine(
  ev: Extract<ClaudeEvent, { t: 'permission-request' }>,
  project: string,
  agent?: string
): SpokenLine {
  const where = project ? ` in ${project}` : ''
  const zhWhere = project ? `（${project}）` : ''
  if (ev.toolName === 'ExitPlanMode')
    return {
      speech: `The plan${where} is ready. Say approve, or keep planning.`,
      subtitle: `計畫${zhWhere}好了。說「批准」，或「再想想」。`
    }
  const i = ev.input
  if (ev.toolName === 'AskUserQuestion')
    return {
      speech: `I have a question${where}. Please answer it on screen.`,
      subtitle: `我有個問題${zhWhere}，請在畫面上回答。`
    }
  if (ev.toolName === 'mcp__avatar__see_screen') {
    const raw = typeof i.reason === 'string' ? i.reason.trim().replace(/[.。]$/, '') : ''
    const why = raw && raw[0].toLowerCase() + raw.slice(1)
    return {
      speech: why
        ? `May I look at your screen? It's to ${why}. Allow it?`
        : 'May I look at your screen? Allow it?',
      subtitle: `我可以看一下你的螢幕嗎？${why ? `（${why}）` : ''}要允許嗎？`
    }
  }
  const file = typeof i.file_path === 'string' ? i.file_path.split('/').pop() : ''
  const cmd = typeof i.command === 'string' ? i.command.replace(/\s+/g, ' ').slice(0, 60) : ''
  const what =
    ev.toolName === 'Bash' && cmd
      ? { en: `run a command: ${cmd}`, zh: `執行指令：${cmd}` }
      : file && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(ev.toolName)
        ? { en: `change ${file}`, zh: `修改 ${file}` }
        : { en: `use ${ev.toolName}`, zh: `使用 ${ev.toolName}` }
  const who = agent || 'The coding agent'
  const zhWho = agent || 'AI Coding Agent'
  return {
    speech: `${who} wants to ${what.en}${where}. Allow it?`,
    subtitle: `${zhWho} 想${what.zh}${zhWhere}。要允許嗎？`
  }
}
