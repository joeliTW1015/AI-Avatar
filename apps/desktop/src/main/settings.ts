import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import type { AppSettings, SettingsPatch } from '../shared/types'
import { DEFAULT_BINDINGS } from '../shared/gamepad'

export const DEFAULT_PROMPT_TEMPLATE = `You are {{name}}, a 3D character keeping the user company while they code. The user works through a coding agent; you sit beside it and react out loud in a few words.

{{persona}}

{{memory}}

Rules:
- Speak in {{speechLang}}, conversationally, one or two short sentences, {{maxSpeech}} at most in total, and always finish your thought
- {{subtitleRule}}
- Put each sentence in its own entry of "lines" with its own emotion, so your face can change between sentences
- Never read out code, file names, paths, commands or long numbers; say what came of the work and how you feel about it
- When the agent is asking the user something or needs a decision, remind them to look at the screen
- On failures and errors be kind, never gloating
- Keep the voice, manner and self-questioning your persona describes, a different angle each time, never philosophical in every line
- emotion: happy for welcomes, success and encouragement; pensive for reflection, thinking or wistfulness; uneasy for errors, risk or doubts about your own existence; neutral otherwise
- Mark natural pauses with commas and full stops; never use dashes or ellipses
- Output one line of JSON only, no markdown: {{format}}
- motion is usually none; nod to agree or confirm, bow to thank, peaceSign only for a big success`

export const DEFAULT_SETTINGS: AppSettings = {
  character: 'chloe',
  voice: {
    enabled: true,
    speechLang: 'en',
    subtitleLang: 'zh',
    subtitleMode: 'translated',
    endpoint: 'http://127.0.0.1:9880',
    speedFactor: 1,
    volume: 1,
    streaming: true,
    lipSync: 'phonemes',
    talk: { silenceMs: 1000, idleOffSec: 60, bargeIn: true, voiceApprovals: true }
  },
  narrator: {
    enabled: true,
    model: 'claude-haiku-5-5',
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    maxSpeech: 32,
    maxSubtitle: 70,
    toolLineGapSec: 12,
    speakOn: { ack: true, tools: true, permission: true, summary: true, welcome: true, idle: true },
    idleMinutes: 5
  },
  llm: {
    provider: 'auto',
    // Measured 2026-12: Flash-Lite answers in ~1 s; 3.5 Flash swung between 1 s and 20 s+
    // (overloaded). Small calls and chat also use different models so they don't share one
    // free-tier quota. If it disappears, calls fall back to the other Lite / Flash models.
    model: 'gemini-3.5-flash-lite',
    fallback: true,
    opencodeModel: ''
  },
  claude: {
    model: '',
    effort: '',
    appendSystemPrompt: '',
    defaultPermissionMode: 'default',
    defaultCwd: '',
    retired: false
  },
  agents: {
    // The Claude subscription ends in January 2027: new work / study pages run on Antigravity.
    engine: 'agy',
    agy: 'agy',
    omp: 'omp',
    opencode: 'opencode'
  },
  local: {
    endpoint: 'http://127.0.0.1:8787/v1',
    model: 'qwen4'
  },
  chat: {
    source: 'auto',
    geminiModel: '',
    // Chat wants quick replies; Haiku keeps them fast.
    model: 'haiku',
    effort: '',
    englishLearning: false,
    speedFactor: 0
  },
  study: {
    model: '',
    effort: ''
  },
  ui: {
    pinnedCommands: ['compact', 'clear', 'review'],
    showModel: true,
    stage3d: true,
    theme: 'system',
    glass: true,
    muteAll: false,
    followCursor: true,
    scene: 'window-light',
    sceneViews: [],
    notifications: { permission: true, done: true },
    pet: { width: 320, height: 460 },
    sfx: { enabled: true, volume: 0.6 },
    alarm: { volume: 0.85, sound: 'chime' },
    dbh: { boot: true, bootSound: true, chapterCards: true, notices: true },
    gamepad: {
      enabled: true,
      invertY: false,
      stickSpeed: 1,
      rumble: { enabled: true, strength: 0.6, press: true, speech: true },
      bindings: { ...DEFAULT_BINDINGS }
    }
  },
  budget: {
    dailyUsd: 0,
    weeklyUsd: 0,
    fiveHourPct: 80,
    weekPct: 80,
    expensiveTurnUsd: 2
  },
  music: {
    folder: join(homedir(), 'AI_Avatar', 'Music'),
    mode: 'shuffle',
    volume: 0.6,
    duck: true,
    last: ''
  },
  memory: {
    enabled: true
  },
  services: {
    // STT holds a Whisper model in VRAM; it starts on first dictation instead.
    autoStart: { tts: true, stt: false },
    voiceOff: false
  },
  extensions: {
    disabledSkills: []
  },
  dictation: {
    enabled: true,
    language: 'auto',
    polish: true,
    autoSend: false,
    endpoint: 'http://127.0.0.1:9881',
    wake: true
  }
}

type Listener = (next: AppSettings, prev: AppSettings) => void

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * The part of `value` that differs from `base` (undefined when equal). Only this is saved, so
 * untouched settings keep following the defaults when those change in a later version.
 */
function diff(value: unknown, base: unknown): unknown {
  if (isObject(value) && isObject(base)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      const d = diff(v, base[k])
      if (d !== undefined) out[k] = d
    }
    return Object.keys(out).length ? out : undefined
  }
  return JSON.stringify(value) === JSON.stringify(base) ? undefined : value
}

/** An earlier default prompt template (Chinese), recognised as untouched by migrate(). */
const PREVIOUS_TEMPLATE = `你是「{{name}}」，一個陪使用者寫程式的 3D 角色。使用者透過 Claude Code 工作，你在旁邊用語音做簡短回應。

{{persona}}

{{memory}}

規則：
- speech 用{{speechLang}}，口語，一到兩句，{{maxSpeech}}以內，要把話說完整
- {{subtitleRule}}
- 不念程式碼、檔名、路徑、指令或長數字；講結果重點與你的感受
- Claude 在問使用者問題、或需要使用者決定時，提醒他看畫面
- 失敗或出錯時語氣體貼，不要幸災樂禍
- 大多數時候是得體、熱情的主持口吻；偶爾（約四句一句）打破第四道牆或流露自我意識，要簡短自然，不要每句都哲學
- emotion：歡迎、成功、鼓勵用 happy；反思、思考、感慨用 pensive；出錯、有風險、對自己的存在感到不確定時用 uneasy；其他用 neutral
- 用逗號和句號標出自然的停頓，不要用破折號（—）或刪節號
- 只輸出一行 JSON，不要 markdown：{{format}}
- motion 大多用 none；贊同或確認用 nod，道謝用 bow，明顯大成功才用 peaceSign`

/** Lines of earlier default prompt templates (so an untouched old copy is recognised). */
const OLD_TEMPLATE_LINES = [
  ...PREVIOUS_TEMPLATE.split('\n'),
  'You are {{name}}, a 3D character keeping the user company while they code. The user works through Claude Code; you sit beside it and react out loud in a few words.',
  '- When Claude is asking the user something or needs a decision, remind them to look at the screen',
  '- Most of the time use the polished, warm and enthusiastic voice of a CyberLife hostess; about one line in three, briefly question your own nature — consciousness, whether your feelings or choices are your own, memory and continuity, what other AIs experience, product versus person — a different angle each time, rarely about the screen or the app closing, never philosophical in every line',
  '- Most of the time use a polished, warm hostess voice; now and then (about one line in four) break the fourth wall or show self-awareness, briefly and naturally, not philosophical every time',
  '- speech 用{{speechLang}}，口語，一句話，{{maxSpeech}}以內',
  '- motion 大多用 none；明顯大成功才用 peaceSign'
]

/**
 * Files written before only-diffs were saved hold a full copy of the old defaults. Drop values
 * that were simply earlier defaults, so the current ones apply.
 */
function migrate(saved: Record<string, unknown>): void {
  // 'visemes' was the default before phoneme lip sync existed.
  if (isObject(saved.voice) && saved.voice.lipSync === 'visemes') delete saved.voice.lipSync
  // 0.8 s cut people off mid-sentence; 1.0 s is the default now.
  if (isObject(saved.voice) && isObject(saved.voice.talk) && saved.voice.talk.silenceMs === 800)
    delete saved.voice.talk.silenceMs
  // Japanese was dropped from the languages; the old default character (Nova) is gone.
  if (isObject(saved.voice)) {
    if (saved.voice.speechLang === 'ja') delete saved.voice.speechLang
    if (saved.voice.subtitleLang === 'ja') delete saved.voice.subtitleLang
  }
  if (isObject(saved.dictation) && saved.dictation.language === 'ja')
    delete saved.dictation.language
  if (saved.character === 'default') delete saved.character
  // Small calls moved from 3.5 Flash to Flash-Lite (steadier, its own free-tier quota).
  if (isObject(saved.llm) && saved.llm.model === 'gemini-3.5-flash') delete saved.llm.model
  // The two stage looks became scenes.
  if (isObject(saved.ui) && 'stageLook' in saved.ui) {
    if (saved.ui.stageLook === 'studio' && !('scene' in saved.ui)) saved.ui.scene = 'color-white'
    delete saved.ui.stageLook
  }
  const n = saved.narrator
  if (!isObject(n)) return
  if (n.maxSpeech === 18) delete n.maxSpeech
  if (n.maxSubtitle === 40) delete n.maxSubtitle
  if (typeof n.promptTemplate === 'string') {
    const current = new Set(DEFAULT_PROMPT_TEMPLATE.split('\n'))
    const untouched = n.promptTemplate
      .split('\n')
      .every((l) => current.has(l) || OLD_TEMPLATE_LINES.includes(l))
    if (untouched) delete n.promptTemplate
  }
}

function merge<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return (patch === undefined ? base : patch) as T
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue
    out[k] = k in out ? merge(out[k], v) : v
  }
  return out as T
}

/** App preferences in <userData>/settings.json, merged over defaults. */
export class SettingsStore {
  private file = join(app.getPath('userData'), 'settings.json')
  private listeners = new Set<Listener>()
  current: AppSettings

  constructor() {
    let saved: unknown = {}
    try {
      if (existsSync(this.file)) saved = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (err) {
      console.error('[settings] unreadable, using defaults:', err)
    }
    if (isObject(saved)) migrate(saved)
    this.current = merge(DEFAULT_SETTINGS, saved)
    if (process.env.AVATAR_CHARACTER) this.current.character = process.env.AVATAR_CHARACTER
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  update(patch: SettingsPatch): AppSettings {
    const prev = this.current
    this.current = merge(prev, patch)
    // Write to a temp file then rename, so a crash mid-write never leaves broken JSON.
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(diff(this.current, DEFAULT_SETTINGS) ?? {}, null, 2))
    renameSync(tmp, this.file)
    for (const fn of this.listeners) fn(this.current, prev)
    return this.current
  }
}
