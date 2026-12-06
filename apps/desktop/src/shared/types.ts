// Types shared by main, preload and renderer. Keep this file free of runtime imports.
import type { SceneId, SceneView, SplatMeta, SplatScene, SplatSceneId } from './scenes'
import type { UiAction } from './appControl'
import type { PadAction } from './gamepad'

/** The interface colour scheme the user picked */
export type ThemeChoice = 'system' | 'light' | 'dark'

/** 'auto': a model classifier approves or denies each request (asks when unsure) */
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'

export type Emotion =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'surprised'
  | 'relaxed'
  | 'thinking'
  | 'uneasy'
  | 'pensive'

export type AvatarMotion =
  | 'none'
  | 'greeting'
  | 'peaceSign'
  | 'modelPose'
  // Procedural gestures (stage/gestures.ts), available for every model
  | 'nod'
  | 'shake'
  | 'bow'
  | 'lookDown'

export type Lang = 'en' | 'zh'
/** Voices the TTS can use: the two settings languages, plus Japanese for reading a Japanese passage aloud */
export type TtsLang = Lang | 'ja'

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** A file attached to a prompt. Images and PDFs travel inline; other files as a path for Claude to Read. */
export interface Attachment {
  kind: 'image' | 'pdf' | 'file'
  name: string
  size: number
  /** Absolute path when the file came from disk */
  path?: string
  mediaType?: string
  /** Base64 payload for images and PDFs */
  data?: string
}

/** What the log shows for an attachment (no payload except a small image preview). */
export interface AttachmentSummary {
  kind: Attachment['kind']
  name: string
  preview?: string
}

export interface ModelOption {
  value: string
  displayName: string
  description: string
  efforts: EffortLevel[]
  /** Shown as its own <optgroup> in the model picker (e.g. Antigravity's Orchestrator models) */
  group?: string
  /** The model the agent runs right now (what "Default" means on pages without their own pick) */
  current?: boolean
}

export interface CommandInfo {
  name: string
  description: string
  argumentHint: string
}

export interface LimitWindow {
  /** 0–1 */
  utilization: number
  resetsAt: string | null
}

/** The plan's 5-hour and weekly usage windows (null = unknown) */
export interface Limits {
  fiveHour: LimitWindow | null
  week: LimitWindow | null
  /** Which provider / quota pool these windows belong to (e.g. 'Antigravity', 'Claude') */
  source?: string
}

export interface McpServerInfo {
  name: string
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled'
  scope?: string
  error?: string
  transport?: string
  tools: { name: string; description?: string }[]
}

export interface McpAddRequest {
  name: string
  scope: 'user' | 'project' | 'local'
  transport: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

export interface SkillInfo {
  /** Name as the SDK knows it: directory name, or plugin:skill */
  id: string
  name: string
  description: string
  source: 'user' | 'project' | 'plugin'
  plugin?: string
  path: string
  enabled: boolean
}

export interface PluginInfo {
  id: string
  name: string
  version: string
  enabled: boolean
  path: string
}

export interface GitFile {
  path: string
  /** Porcelain status letters for index and worktree ('.' when unchanged) */
  index: string
  worktree: string
  untracked: boolean
  added?: number
  removed?: number
}

export interface GitStatus {
  isRepo: boolean
  cwd: string
  branch?: string
  upstream?: string
  ahead: number
  behind: number
  files: GitFile[]
  branches: string[]
  remoteBranches: string[]
  remotes: string[]
  log: { hash: string; subject: string; author: string; date: string }[]
}

export interface SessionSummary {
  id: string
  title: string
  cwd: string
  lastModified: number
  gitBranch?: string
}

/** A line the avatar says, with an optional translation shown as the subtitle. */
export interface SpokenLine {
  speech: string
  subtitle?: string
  /** Speak in this language instead of the voice setting (reading a document aloud) */
  lang?: TtsLang
}

export interface AppSettings {
  /** Folder name under characters/ */
  character: string
  voice: {
    enabled: boolean
    speechLang: Lang
    subtitleLang: Lang | 'off'
    /** translated: subtitle only; both: subtitle plus the spoken line */
    subtitleMode: 'translated' | 'both'
    endpoint: string
    speedFactor: number
    volume: number
    /** Play audio as GPT-SoVITS produces it instead of waiting for the whole line */
    streaming: boolean
    /**
     * phonemes: mouth shapes from recognized phonemes (needs the STT service; English speech),
     * falling back to visemes; visemes: vowel shapes from the audio spectrum; volume: open/close
     */
    lipSync: 'phonemes' | 'visemes' | 'volume'
    /** Talk mode (hands-free conversation) */
    talk: {
      /** Silence that ends an utterance (ms) */
      silenceMs: number
      /** Turn talk mode off after this long without speech (s) */
      idleOffSec: number
      /** Talking over the avatar stops her */
      bargeIn: boolean
      /** Answer permission requests by voice (risky ones still need a click) */
      voiceApprovals: boolean
    }
  }
  narrator: {
    enabled: boolean
    model: string
    promptTemplate: string
    /** Words for English, characters for Chinese */
    maxSpeech: number
    maxSubtitle: number
    toolLineGapSec: number
    speakOn: {
      ack: boolean
      tools: boolean
      permission: boolean
      summary: boolean
      /** A personal welcome when the app opens */
      welcome: boolean
      /** Speak up on her own when the user has been idle (window focused) */
      idle: boolean
    }
    /** Idle minutes before the first unprompted remark (then doubling) */
    idleMinutes: number
  }
  /** The app's own small-model calls (narrator, memory, translation, Objective…) */
  llm: {
    /** auto = Gemini once an API key is set, otherwise Claude */
    provider: 'auto' | 'gemini' | 'claude'
    /** Gemini model id for the app's small calls; empty = the newest Flash-Lite the key can use */
    model: string
    /** When Gemini fails (quota, overload): try OpenCode's free models, then a loaded local model */
    fallback: boolean
    /** OpenCode model for that fallback (`opencode/<id>-free`); empty = pick a working free one */
    opencodeModel: string
  }
  claude: {
    /** Empty = Claude Code's default */
    model: string
    /** Empty = the model's default */
    effort: EffortLevel | ''
    appendSystemPrompt: string
    defaultPermissionMode: PermissionMode
    /** Empty = $AVATAR_CWD or home */
    defaultCwd: string
    /**
     * The subscription has ended: nothing runs on Claude any more — Claude pages move to the
     * default engine (carrying their conversation), chat and small calls never pick Claude.
     */
    retired: boolean
  }
  /** Coding agents for work / study pages */
  agents: {
    /** The engine new work / study pages start with */
    engine: WorkEngine
    /** Commands that start each agent's ACP server (`<command> acp`) */
    agy: string
    omp: string
    opencode: string
  }
  /** The local model (OpenAI-compatible endpoint; llm-ctl on this machine) */
  local: {
    endpoint: string
    /** Model id the chat pages use by default */
    model: string
  }
  chat: {
    /** Where chat replies come from by default: auto = Gemini once a key is set, else Claude */
    source: ChatSource | 'auto'
    /** Gemini model for chat pages ('' = the small-model setting) */
    geminiModel: string
    /** Model for chat mode; empty = same as claude.model */
    model: string
    /** Empty = same as claude.effort */
    effort: EffortLevel | ''
    /** English Learning Mode: dictation skips the small-model clean-up and she corrects in detail */
    englishLearning: boolean
    /** Speaking speed of her replies on chat pages (0.6–1.5); 0 = the voice setting's */
    speedFactor: number
  }
  study: {
    /** Model for study pages; empty = same as claude.model */
    model: string
    /** Empty = same as claude.effort */
    effort: EffortLevel | ''
  }
  ui: {
    /** Slash command names (without "/") shown as one-click chips (Claude default) */
    pinnedCommands: string[]
    /** Per-engine pinned slash commands (overrides defaults for each coding agent) */
    pinnedByEngine?: Partial<Record<WorkEngine, string[]>>
    /** Eyes and head follow the mouse while idle */
    /** Show the 3D model (off: scene, voice, subtitles and HUD stay, in the pet window too) */
    showModel: boolean
    /** The 3D stage (model, background, camera) is on; off: a light grey stage with a blue voice ring, nothing rendered */
    stage3d: boolean
    /** Light / dark (Tokyo Night) interface; system follows the desktop's colour scheme */
    theme: ThemeChoice
    /** Frosted glass on the cards and panels that float over the stage (off: solid panels) */
    glass: boolean
    /** Everything silent: her voice, music, interface sounds (the reminder alarm still rings) */
    muteAll: boolean
    followCursor: boolean
    /** The stage background (a 3D place or a colour); the pet is always transparent */
    scene: SceneId
    /** 360° photos turned / tilted in the Adjust panel (3D scans keep theirs in scene.json) */
    sceneViews: SceneView[]
    /** Desktop notifications while the window is in the background */
    notifications: { permission: boolean; done: boolean }
    /** Pet-mode window size (Wayland gives apps no say over position) */
    pet: { width: number; height: number }
    /** Interface sound effects (synthesized, game-menu style) */
    sfx: { enabled: boolean; volume: number }
    /** Reminder alarm (its own loudness, independent of the interface sounds) */
    alarm: { volume: number; /** An id from shared/alarms.ts */ sound: string }
    /** DBH touches: boot / shutdown sequence, chapter cards, ▲▼ notices */
    dbh: { boot: boolean; bootSound: boolean; chapterCards: boolean; notices: boolean }
    /** Game controller (Gamepad API; works while a window of the app has focus) */
    gamepad: {
      enabled: boolean
      /** Right stick up/down turned around (camera) */
      invertY: boolean
      /** Right stick scroll / camera speed (1 = normal) */
      stickSpeed: number
      rumble: {
        enabled: boolean
        /** 0…1 */
        strength: number
        /** A short buzz on every button press */
        press: boolean
        /** Buzz with her voice while she speaks */
        speech: boolean
      }
      /** Action → standard button index (shared/gamepad.ts) */
      bindings: Record<PadAction, number>
    }
  }
  /** Spending alerts (0 = no limit) */
  budget: {
    dailyUsd: number
    weeklyUsd: number
    /** Plan usage (5-hour / weekly window) that triggers a warning, in % */
    fiveHourPct: number
    weekPct: number
    /** A turn costing more than this is highlighted in the log */
    expensiveTurnUsd: number
  }
  music: {
    /** Library root: one sub-folder per category */
    folder: string
    mode: MusicMode
    volume: number
    /** Lower the music while she speaks */
    duck: boolean
    /** Library path of the last track played (shown, never auto-played) */
    last: string
  }
  memory: {
    /** Remember things about the user and use them in everything the avatar says */
    enabled: boolean
  }
  services: {
    /** Start local services with the app (only when their endpoint is on this machine) */
    autoStart: { tts: boolean; stt: boolean }
    /** Switched off from the status readout: nothing starts them until switched back on */
    voiceOff: boolean
  }
  extensions: {
    /** Skill ids hidden from Claude (applied when a session starts) */
    disabledSkills: string[]
  }
  dictation: {
    enabled: boolean
    language: 'auto' | 'zh' | 'en'
    /** Clean up fillers and add punctuation with a small model */
    polish: boolean
    autoSend: boolean
    endpoint: string
    /** "Hey <character>" starts a one-shot dictation that is sent to the active page */
    wake: boolean
  }
}

export type SettingsPatch = {
  [K in keyof AppSettings]?: AppSettings[K] extends object
    ? Partial<AppSettings[K]>
    : AppSettings[K]
}

export interface CharacterVoice {
  engine: 'gpt-sovits' | 'none'
  /** Reference clip for zero-shot cloning, relative to the character dir */
  refAudio: string
  promptText: string
  promptLang: Lang
  /** Fine-tuned weights (relative to the character dir); base models are used when absent */
  gptWeights?: string
  sovitsWeights?: string
  /** Speaking speed of this voice, multiplied with the speed setting (1 = as trained) */
  speed?: number
}

export interface CharacterConfig {
  name: string
  /** One English line on who they are, for the other characters (they know of each other) */
  summary?: string
  model: string
  /** How far the mouth opens when speaking (1 = as tuned for Chloe) */
  mouth?: number
  animations: Record<string, string>
  voice: CharacterVoice
  /** Canned lines keyed by trigger (ack, permission, interrupt, tool:<Name>); one is picked at random */
  lines: Record<string, SpokenLine[]>
  /** Wake word ("Hey <name>"): spellings Whisper may write for the name, and its language */
  wake?: { words: string[]; lang: 'en' | 'zh' }
}

/** Canned lines she says for voice-input events */
export type TalkCue = 'talkOff' | 'needsClick' | 'sayAllowOrDeny' | 'noSession'

export interface CharacterBundle {
  id: string
  config: CharacterConfig
  persona: string
}

export interface VoiceCandidate {
  file: string
  text: string
  seconds: number
  sim: number
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

/** Who answers a chat page */
export type ChatSource = 'claude' | 'gemini' | 'local'

/**
 * Who runs a work / study page: Claude Code, or another coding agent over ACP — Antigravity
 * (`agy acp`, Google login), oh-my-pi (`omp acp`, local models), OpenCode (`opencode acp`)
 */
export type WorkEngine = 'claude' | 'agy' | 'omp' | 'opencode'

/** A toast main asks the windows to show, optionally with a button that switches a page */
export interface AppNotice {
  label: string
  detail: string
  tone: 'info' | 'warn' | 'alert'
  action?:
    | { label: string; kind: 'chat-source'; value: ChatSource; page: string }
    | { label: string; kind: 'engine'; value: WorkEngine; page: string }
}

/** Normalized events streamed from the Claude session in main to the renderer. */
export type ClaudeEvent =
  | { t: 'init'; sessionId: string; model: string; cwd: string; permissionMode: string }
  | { t: 'mode'; mode: PermissionMode }
  | { t: 'busy'; busy: boolean }
  /** The Objective shown top right: the user's request, summarized (not the raw prompt) */
  | { t: 'objective'; text: string }
  | {
      t: 'user'
      text: string
      attachments?: AttachmentSummary[]
      /** Transcript id of this message (rewind target) */
      uuid?: string
      /** The chain entry before it (a conversation rewind forks there; none for the first) */
      prevUuid?: string
      /** Typed elsewhere (the Claude app / claude.ai through Remote Control) */
      remote?: boolean
      /** When it was sent (ms; transcripts only — live events are stamped on arrival) */
      at?: number
    }
  | { t: 'text-delta'; blockKey: string; text: string }
  | { t: 'text'; blockKey: string; text: string; at?: number }
  | {
      t: 'tool-use'
      id: string
      name: string
      input: Record<string, unknown>
      parentId: string | null
    }
  | {
      t: 'tool-result'
      toolUseId: string
      content: string
      isError: boolean
      /** Thumbnails of images in the result (a screenshot Claude looked at) */
      images?: string[]
    }
  | {
      t: 'permission-request'
      reqId: string
      toolName: string
      input: Record<string, unknown>
      title?: string
      description?: string
      reason?: string
      /** Open on the decline option; no one-key approve */
      defaultToNo?: boolean
      /** Hide the "allow for this session" option */
      noAlwaysAllow?: boolean
      /** Current file content for Write, so the dial can show a diff (null = new file) */
      before?: string | null
    }
  | { t: 'permission-resolved'; reqId: string }
  | { t: 'todos'; todos: TodoItem[] }
  | {
      t: 'result'
      isError: boolean
      /** The turn ended because the user interrupted it */
      interrupted: boolean
      subtype: string
      text: string
      costUsd: number
      durationMs: number
      numTurns: number
      /** This turn's share of costUsd (which is cumulative for the session) */
      turnCostUsd?: number
      /** This turn's tokens; cache = cache reads + cache writes */
      tokens?: { input: number; output: number; cache: number }
      model?: string
    }
  | { t: 'context'; used: number; max: number }
  | { t: 'capabilities'; models: ModelOption[]; commands: CommandInfo[] }
  /** Plan usage windows; null when the account has no plan limits */
  | { t: 'limits'; fiveHour: LimitWindow | null; week: LimitWindow | null; source?: string }
  /**
   * Remote Control of this page's session (claude.ai/code, the Claude app): `state` is
   * off / connecting / the CLI's bridge state (ready, connected, reconnecting, failed…)
   */
  | { t: 'remote'; state: string; url?: string | null; detail?: string }
  /** Ultracode (Workflow orchestration) for this page's session; `error` when it could not stay on */
  | { t: 'ultracode'; on: boolean; error?: string }
  /** The turn was refused because a plan usage limit is used up (`resetsAt` null when unknown) */
  | {
      t: 'limit-hit'
      window: 'five_hour' | 'seven_day' | 'other'
      resetsAt: string | null
      /** Set by main: this page already continues by itself when usage returns */
      auto?: boolean
    }
  /** Replaces the log with a resumed session's transcript */
  | { t: 'history'; sessionId: string; cwd: string; events: ClaudeEvent[] }
  | { t: 'error'; message: string }

export type PermissionDecision = 'allow' | 'allow-session' | 'deny' | 'explain'

/** Extra data for a permission answer: a reason sent back to Claude, or a mode to switch to. */
export interface PermissionExtra {
  message?: string
  mode?: PermissionMode
  /** AskUserQuestion: the chosen option labels (or typed text) per question text */
  answers?: Record<string, string>
}

/** One question of Claude's AskUserQuestion tool */
export interface AskQuestion {
  question: string
  header?: string
  multiSelect?: boolean
  options: { label: string; description?: string }[]
}

/**
 * The three ways of working with Claude and the avatar: project work (Claude Code in a folder,
 * she comments), chatting with her, and studying a document with a reader beside the chat.
 */
export type SessionMode = 'work' | 'chat' | 'study'

/** A session the app keeps (sessions.json): one page shows exactly one of these. */
export interface AppSession {
  id: string
  name: string
  mode: SessionMode
  /** Work: the project folder. Chat / study: the session's own folder (~/AI_Avatar/<Mode>/<name>) */
  cwd: string
  /** Study: the .pdf / .md being read (absolute path; never copied) — single-file sessions */
  doc?: string
  /** Study: the folder being read (absolute path; never copied) — folder sessions */
  folder?: string
  /** Study: open file tabs, split and sidebar, as the reader left them */
  studyLayout?: StudyLayout
  /** The Claude Code transcript, once there is one */
  claudeSessionId: string | null
  /** Study: page count of the document (known once the viewer has opened it) */
  pages?: number
  /** Chat: upgraded from the light session to full Claude Code (tools) */
  full?: boolean
  /** Chat: who answers this page (unset = settings.chat.source) */
  source?: ChatSource
  /** Work / study: which agent runs it (unset = claude if it has a Claude transcript, else settings.agents.engine) */
  engine?: WorkEngine
  /** Each ACP agent's own session id for this page (resumed with session/load) */
  acpSessions?: Partial<Record<Exclude<WorkEngine, 'claude'>, string>>
  /** Model and effort for this session (empty: the app defaults) */
  model?: string
  effort?: EffortLevel | ''
  /** Work: the DBH-style chapter title given when its first message was sent */
  chapter?: string
  /** Work: Remote Control stays on (re-enabled whenever its CLI starts) */
  remote?: boolean
  /** Work: ultracode stays on (applied whenever its CLI starts) */
  ultracode?: boolean
  createdAt: number
  lastUsedAt: number
}

/** Chloe's standing with the user and her own state of mind (DBH-style, shown in the HUD) */
export type NoticeKind = 'relationship' | 'instability' | 'status'

export interface BondState {
  /** -100…100 */
  relationship: number
  /** Distant, Neutral, Friendly… */
  status: string
  /** 0…100, drifting back down over time */
  instability: number
  /** Recent relationship changes, newest last */
  changes: { ts: number; delta: number; reason: string }[]
  /** Questionnaire answers */
  answers: { id: string; q: string; zh: string; a: string; ts: number }[]
}

/** A questionnaire question Chloe asks (once a day at most) */
export interface Question {
  id: string
  /** English (she says it) and Traditional Chinese */
  q: string
  zh: string
  kind: 'ethics' | 'rights' | 'life'
}

/** The morning briefing shown with her first greeting of the day */
export interface Briefing {
  date: string
  /** The previous day (5 AM to 5 AM) */
  yesterday: { turns: number; costUsd: number; inputTokens: number; outputTokens: number }
  /** Commits other people pushed to a project's remote that are not pulled yet */
  incoming: {
    project: string
    commits: { title: string; author: string; time: number }[]
  }[]
  /** The user's to-do list: what is open, and what got done yesterday */
  todos: { open: string[]; done: string[] }
}

/** Today's weather in one city */
export interface BriefingWeather {
  city: string
  /** Her words: a short English line with the temperature and the rain */
  line: string
}

/** A digest item: one point synthesized from several outlets */
export interface BriefingNews {
  text: string
  region: 'TW' | 'INT'
  sources: string[]
}

/** The slow part of the briefing (weather, news), sent when it is ready */
export interface BriefingFeed {
  weather: BriefingWeather[]
  news: BriefingNews[]
}

/** An item on the user's own to-do list */
export interface TodoEntry {
  id: string
  text: string
  createdAt: number
  /** When it was ticked off (absent: still open) */
  doneAt?: number
}

/** A reminder: rings at `at` with Chloe saying it's time for `label` */
export interface Timer {
  id: string
  label: string
  /** When it rings (epoch ms) */
  at: number
  createdAt: number
  /** Ringing now (until stopped, snoozed, or it gives up after a few minutes) */
  ringing?: boolean
}

/** A file in a chat / study session's folder */
export interface SessionFile {
  path: string
  /** Relative to the session folder */
  name: string
  size: number
  mtime: number
}

/** A highlighted passage of a studied document (with an optional note) */
export interface StudyHighlight {
  id: string
  /** PDF page (1-based); 0 for Markdown */
  page: number
  /** PDF: boxes on the page as fractions of its width / height [x, y, w, h] */
  rects: [number, number, number, number][]
  /** PDF: 2 = rects measured on a text layer that lines up with the page; older ones are
   *  measured again from their text */
  v?: 2
  /** The highlighted text (Markdown: searched for when `at` no longer fits) */
  text: string
  /** Markdown: position in the rendered text (characters without whitespace) and the text there,
   *  so the passage is found exactly, even inside math or lists */
  at?: [number, number]
  flat?: string
  prefix?: string
  suffix?: string
  note?: string
  createdAt: number
}

export interface StudyBookmark {
  id: string
  page: number
  label: string
  /** Markdown: scroll position as a fraction of the document */
  at?: number
  createdAt: number
}

/** Bookmarks, highlights and notes of one document (kept per file path, shared by sessions) */
export interface StudyAnnotations {
  doc: string
  bookmarks: StudyBookmark[]
  highlights: StudyHighlight[]
  /** Where the reader was last (PDF page, or Markdown scroll fraction) */
  lastPage?: number
  /** PDF: the view's top-left within that page, in PDF units */
  lastTop?: number
  lastLeft?: number
  lastScroll?: number
}

/** How the reader shows a file */
export type StudyDocKind = 'pdf' | 'md' | 'code' | 'image'
/** A file in a studied folder: readable as one of those, or a converted Office file, or neither */
export type StudyFileKind = StudyDocKind | 'office' | null

/** A study page's document, as the reader opens it */
export interface StudyDoc {
  path: string
  /** Relative to the studied folder (folder sessions) or the file name */
  rel: string
  name: string
  kind: StudyDocKind
  /** PDF bytes, or the text (Markdown, code, plain text); images: '' (loaded from `url`) */
  data: ArrayBuffer | string
  /** Code: the highlight.js language ('' = plain text) */
  lang?: string
  /** Images: studydoc:// address */
  url?: string
  /** Size and modification time, to notice it changed or moved on disk */
  stamp: string
  annotations: StudyAnnotations
  /** The per-page text index matches the file (no need to extract it again) */
  indexed: boolean
}

/** An entry of a studied folder, as the file tree lists it */
/** A translated selection: from the dictionary (short English terms) or from Haiku */
export interface StudyTranslation {
  text: string
  via: 'dictionary' | 'haiku' | 'gemini' | 'opencode' | 'local'
}

export interface StudyEntry {
  rel: string
  name: string
  dir: boolean
  kind: StudyFileKind
  size: number
  mtime: number
  /** Highlights + bookmarks in it, and how far it has been read (0…1) */
  marks?: { notes: number; read?: number }
}

/** A search hit in a studied folder: a PDF page (line 0) or a line of a text file (page 0) */
export interface StudySearchHit {
  rel: string
  page: number
  line: number
  text: string
}

/** One editor group of the study reader: its file tabs (relative paths) */
export interface StudyGroup {
  tabs: string[]
  active: string
  /** The preview tab (replaced by the next file opened with a single click) */
  preview?: string
}

export type StudySide = 'files' | 'search' | 'outline' | 'marks' | 'notes'

/** The study reader's layout, kept with the session */
export interface StudyLayout {
  /** One group, or two side by side */
  groups: StudyGroup[]
  /** The group with the keyboard / the one questions refer to */
  focus: number
  side: StudySide | null
  /** Expanded folders of the file tree */
  open: string[]
  /** Split: the left group's share of the width */
  split?: number
}

/** What a study page reads: a folder, or one file */
export interface StudyWorkspace {
  /** The folder (single-file sessions: the file's folder) */
  root: string
  /** Single-file session: its file (relative to root) */
  single?: string
  /** LibreOffice is there: Office files open (as PDFs) */
  office: boolean
  layout: StudyLayout | null
}

/** Files that changed on disk under a studied folder (stamp null: gone) */
export interface StudyChange {
  page: string
  /** Folders whose listing changed ('' = the root) */
  dirs: string[]
  files: { rel: string; stamp: string | null }[]
}

/** What the New page dialog asks for */
export interface NewSessionRequest {
  name: string
  mode: SessionMode
  /** Work: the project folder */
  cwd?: string
  /** Study: the document */
  doc?: string
  /** Study: the folder (instead of one document) */
  folder?: string
  /** Work: adopt an existing Claude Code session (one started in a terminal) */
  claudeSessionId?: string
}

export interface MemoryEntry {
  ts: number
  /** 'chloe': the character speaking (any character; see `by`) */
  who: 'user' | 'chloe'
  mode: SessionMode
  text: string
  /** Which character said it (memory is shared by all of them); absent on old entries */
  by?: string
}

/** The avatar's own memory of the user (separate from Claude Code's). */
export interface MemoryState {
  /** Long-term facts about the user, most important first */
  facts: string[]
  /** Summary of older conversation */
  digest: string
  /** Recent entries, verbatim */
  recent: MemoryEntry[]
  /** Things that happened, kept long (older exchanges folded in); only the relevant few reach a prompt */
  episodes: Episode[]
  /** Her own views of the user and the work, first person; they change over time (the diary) */
  opinions: string[]
  /** How her latest lines began, so she does not open the same way again */
  said: { ts: number; opener: string }[]
  /** The day the diary was last written (YYYY-MM-DD) */
  diaryDate: string
  updatedAt: number
}

/** One remembered event */
export interface Episode {
  id: string
  ts: number
  text: string
  /** 1 (small) … 5 (important) */
  importance: number
  /** Words that bring it to mind (English and the user's own language) */
  tags: string[]
}

export type ServiceName = 'tts' | 'stt'

export interface ServiceState {
  name: ServiceName
  /** external: something else already serves the port; unmanaged: remote endpoint or no script */
  status: 'stopped' | 'starting' | 'ready' | 'error' | 'external' | 'unmanaged'
  detail: string
  /** Started by this app (so the app may stop it) */
  owned: boolean
}

/** What the usage history is bucketed by ('minute' = 5-minute buckets, e.g. 12 = past 1 hour) */
export type UsageUnit = 'day' | 'hour' | 'minute'

/** Which model provider / agent handled a recorded turn or small-model call */
export type UsageSource = 'claude' | 'agy' | 'opencode' | 'omp' | 'gemini' | 'local'

export interface UsageDay {
  /** YYYY-MM-DD, "YYYY-MM-DD HH", or "YYYY-MM-DD HH:MM" (5-min bucket), local time */
  date: string
  /** Start of the bucket */
  ts: number
  costUsd: number
  turns: number
  inputTokens: number
  outputTokens: number
  cacheTokens: number
  /** Of costUsd: the app's own small-model calls (narrator, memory, dictation, git) */
  helperCostUsd: number
}

/** Whether a Gemini API key is available (never the key itself) */
export interface LlmKeyStatus {
  set: boolean
  source: 'stored' | 'env' | ''
  /** Last four characters, for recognition */
  hint: string
  /** Stored with the OS keyring (false = plain file, 0600) */
  encrypted: boolean
}

export interface LlmTestResult {
  ok: boolean
  model: string
  reply?: string
  error?: string
  ms: number
}

/** The app's own small-model calls, per purpose */
export interface HelperUsageTotal {
  kind: 'narrator' | 'memory' | 'dictation' | 'git' | 'study' | 'briefing'
  costUsd: number
  calls: number
  inputTokens: number
  outputTokens: number
  cacheTokens: number
}

export interface SourceUsageTotal {
  source: UsageSource
  turns: number
  calls: number
  costUsd: number
  inputTokens: number
  outputTokens: number
  cacheTokens: number
}

export interface ModelUsageTotal {
  source: UsageSource
  model: string
  turns: number
  calls: number
  costUsd: number
  inputTokens: number
  outputTokens: number
  cacheTokens: number
}

export interface UsageHistory {
  days: UsageDay[]
  projects: {
    cwd: string
    costUsd: number
    turns: number
    inputTokens: number
    outputTokens: number
    cacheTokens: number
  }[]
  helpers: HelperUsageTotal[]
  sources: SourceUsageTotal[]
  models: ModelUsageTotal[]
  limits: { ts: number; fiveHour: number | null; week: number | null; source?: string }[]
  /** Turns before this time were rebuilt from Claude Code's transcripts (cost estimated) */
  backfilledUntil?: number
}

export type ConfigScope = 'user' | 'project' | 'local'

export interface MemoryFile {
  path: string
  scope: ConfigScope | 'auto'
  label: string
  exists: boolean
}

export interface HookEntry {
  /** scope:event:group:index, stable until the file changes */
  id: string
  scope: ConfigScope
  event: string
  matcher: string
  type: string
  command: string
  timeout?: number
}

/** Events from the narrator (main) that drive the avatar. */
export type AvatarEvent =
  | {
      t: 'say'
      id: string
      speech: string
      subtitle?: string
      emotion: Emotion
      motion: AvatarMotion
      audio: ArrayBuffer | null
      /** Audio follows as say-chunk events, ended by say-end */
      stream?: boolean
      /** Phoneme onsets and pitch of `audio` (phoneme lip sync) */
      track?: SpeechTrack
    }
  /** 16-bit mono PCM for a streaming line, with the phonemes and pitch in it when known */
  | { t: 'say-chunk'; id: string; pcm: ArrayBuffer; sampleRate: number; track?: SpeechTrack }
  | { t: 'say-end'; id: string }
  | { t: 'emotion'; emotion: Emotion }
  | { t: 'tts-status'; ok: boolean; detail: string }
  /** A reminder went off: play the alarm in the window showing her */
  | { t: 'alarm'; id: string; label: string }
  /** Reading a document aloud: chunk `index` of the passage on `page` is being spoken (-1: done) */
  | { t: 'reading'; page: string; index: number }
  /**
   * DBH-style notice: CHLOE ▲ / SOFTWARE INSTABILITY ▲, or her relationship status changing
   * (kind 'status', label = the new status: the game's path unlock)
   */
  | {
      t: 'notice'
      kind: NoticeKind
      dir: 'up' | 'down'
      label: string
      delta?: number
    }
  /** The to-do list was cleared: the game's mission result */
  | { t: 'mission'; ok: boolean }
  /** Something new she learned (a questionnaire answer): the game's unlock animation */
  | { t: 'unlock'; label: string; detail?: string }
  /** Today's questionnaire question (null: closed) */
  | { t: 'question'; question: Question | null }
  /** The morning briefing card */
  | { t: 'briefing'; briefing: Briefing }
  /** Weather and news for the briefing card; null when they could not be had */
  | { t: 'briefing-feed'; feed: BriefingFeed | null }
  /** A new chapter of work */
  | { t: 'chapter'; title: string; place: string; at: number }
  /** The app is closing: show the shutdown screen */
  | { t: 'shutdown' }

/** Timing of speech audio: phoneme onsets (IPA) and voiced pitch, in seconds from its start */
export interface SpeechTrack {
  phones: { t: number; ph: string }[]
  f0: { t: number; hz: number }[]
}

export interface CharacterInfo {
  name: string
  /** URL (avatar:// protocol) of the VRM model */
  modelUrl: string
  animations: Record<string, string>
  /** What the wake word listens for: "Hey <words>" (names and spellings), in this language */
  wake: { words: string[]; lang: 'en' | 'zh' }
  /** How far the mouth opens when speaking (1 = as tuned for Chloe) */
  mouth: number
}

/** One project-work tab (a Claude Code session of its own) */
/** A page: one open AppSession */
export interface TabInfo {
  id: string
  /** The AppSession shown */
  appSessionId: string
  mode: SessionMode
  /** The session's name, for labels */
  name: string
  cwd: string
  /** Study: the document */
  doc?: string
  /** Study: the folder */
  folder?: string
  /** Claude Code transcript id */
  sessionId: string | null
  model: string
  effort: EffortLevel | ''
  /** The CLI has run (restored pages start when first shown) */
  started: boolean
  /** A turn is running in its CLI right now (main's own view) */
  working?: boolean
  /** Remote Control is switched on for this page */
  remote?: boolean
  /** Ultracode is switched on for this page */
  ultracode?: boolean
  /** Chat: who answers it now */
  source?: ChatSource
  /** Work / study: which agent runs it now */
  engine?: WorkEngine
  /**
   * claude = Claude Code; api = a chat API (Gemini, local); acp = another coding agent.
   * Only claude has rewind, MCP management, Remote Control, Ultracode and plan limits.
   */
  backend: 'claude' | 'api' | 'acp'
}

export interface TabsState {
  tabs: TabInfo[]
  activeId: string
}

export type RewindTarget = 'both' | 'conversation' | 'code'

export interface RewindRequest {
  uuid: string
  prevUuid?: string
  what: RewindTarget
  dryRun?: boolean
  /** The message's text, so the avatar can forget the rewound exchange too */
  text?: string
}

export interface RewindResult {
  /** Files that differ from the checkpoint (dry run) or were restored */
  files: string[]
  insertions: number
  deletions: number
  /** Why the files can't be restored (no checkpoint for that turn, …) */
  error?: string
}

export type MusicMode = 'order' | 'shuffle'

export interface MusicTrack {
  /** Path inside the library (also its id) */
  id: string
  title: string
  /** First-level folder; '' for files at the library root */
  category: string
  /** Folders between the category and the file ("ClassicalMusic/Chopin/Album - Chopin： Nocturnes"); '' if none */
  folder: string
  /** Track number from a leading "01 " in the file name (album order) */
  no?: number
}

/** A folder of the library (a category, or an artist / album inside one) */
export interface MusicFolder {
  /** Path inside the library ("Joe's Favorite/ClassicalMusic/Chopin") */
  path: string
  /** Its own name, without an "Album - " prefix */
  name: string
  depth: number
  /** Tracks inside it, sub-folders included */
  count: number
}

export type MusicAction = 'pause' | 'resume' | 'toggle' | 'replay' | 'next' | 'previous' | 'stop'

export interface MusicState {
  track: MusicTrack | null
  playing: boolean
  mode: MusicMode
  /** What the queue holds: the whole library, a category, or search results */
  scope: string
  /** Position in the queue and its length */
  index: number
  length: number
  /** Changes when the current track must start over (replay, or the same track again) */
  nonce: number
}

export interface MusicLibrary {
  folder: string
  categories: { name: string; count: number }[]
  /** Every folder, in tree order */
  folders: MusicFolder[]
  tracks: MusicTrack[]
}

export interface AppApi {
  pickDirectory(): Promise<string | null>
  /** Send to a page (default: the active one) */
  send(text: string, attachments?: Attachment[], page?: string): Promise<void>
  interrupt(page?: string): Promise<void>
  /** Remote Control for a work page: control the same session from the Claude app / claude.ai */
  setRemote(on: boolean, page?: string): Promise<void>
  /** After a usage limit: continue the interrupted work by itself once usage returns (or stop waiting) */
  autoResume(on: boolean, page?: string): Promise<void>
  setPermissionMode(mode: PermissionMode): Promise<void>
  respondPermission(
    reqId: string,
    decision: PermissionDecision,
    extra?: PermissionExtra
  ): Promise<void>
  getCharacter(): Promise<CharacterInfo>
  getDefaultCwd(): Promise<string>
  /** `page`: the page an event came from (absent for app-wide events such as limits) */
  onClaudeEvent(cb: (ev: ClaudeEvent, page?: string) => void): () => void
  onAvatarEvent(cb: (ev: AvatarEvent) => void): () => void

  getSettings(): Promise<AppSettings>
  updateSettings(patch: SettingsPatch): Promise<AppSettings>
  defaultPromptTemplate(): Promise<string>
  onSettingsChanged(cb: (s: AppSettings) => void): () => void
  /** The app is dark right now (main's nativeTheme: the setting, or the desktop's scheme) */
  themeDark(): Promise<boolean>
  onThemeDark(cb: (dark: boolean) => void): () => void
  listCharacters(): Promise<{ id: string; name: string }[]>
  getCharacterBundle(id: string): Promise<CharacterBundle>
  saveCharacter(
    id: string,
    data: { config?: Partial<CharacterConfig>; persona?: string }
  ): Promise<void>
  listVoiceCandidates(id: string): Promise<VoiceCandidate[]>
  useVoiceCandidate(id: string, file: string): Promise<void>
  previewVoice(line?: SpokenLine): Promise<boolean>
  /** Fired when the active character (model, voice or persona) is reloaded */
  onCharacterChanged(cb: () => void): () => void

  /** Model / effort of a page's session (default: the active page); remembered per session */
  setModel(model: string, page?: string): Promise<void>
  getCapabilities(): Promise<{ models: ModelOption[]; commands: CommandInfo[] } | null>
  setEffort(effort: EffortLevel | '', page?: string): Promise<void>
  /** Work pages: ultracode (Claude runs many agents through the Workflow tool) on or off */
  setUltracode(on: boolean, page?: string): Promise<void>
  pickAttachments(): Promise<Attachment[]>
  /** Read a dropped file by path (use getPathForFile first) */
  readAttachment(path: string): Promise<Attachment>
  getPathForFile(file: File): string
  /** Claude Code sessions not yet in the app (started in a terminal), for importing into Work */
  listImportable(): Promise<SessionSummary[]>

  /** The app's sessions (all modes), most recently used first */
  appSessions(): Promise<AppSession[]>
  /** Create a session and open it in a new page; returns the page id */
  createSession(req: NewSessionRequest): Promise<string>
  /** Show a session: its page if open, else a new page; returns the page id */
  openAppSession(id: string): Promise<string>
  renameAppSession(id: string, name: string): Promise<void>
  /** Delete a session: its transcript, and for chat / study its folder (never a project folder) */
  deleteAppSession(id: string): Promise<void>
  /** Reminders, soonest first */
  todosList(): Promise<TodoEntry[]>
  todosAdd(text: string): Promise<TodoEntry>
  todosToggle(id: string): Promise<void>
  /** New order of the whole list, finished items included */
  todosReorder(ids: string[]): Promise<void>
  todosRename(id: string, text: string): Promise<void>
  todosRemove(id: string): Promise<void>
  todosClearDone(): Promise<void>
  onTodos(cb: (list: TodoEntry[]) => void): () => void
  /** Chloe (or main) asks the interface to do something */
  onUiAction(cb: (a: UiAction) => void): () => void
  timersList(): Promise<Timer[]>
  /** In `minutes`, or at a time of day (`at`, epoch ms) */
  timersAdd(req: { label: string; minutes?: number; at?: number }): Promise<Timer>
  timersCancel(id: string): Promise<void>
  /** Ring again in `minutes` */
  timersSnooze(id: string, minutes: number): Promise<void>
  onTimers(cb: (list: Timer[]) => void): () => void
  /** Music: the library (rescanned), playing something, the transport buttons */
  musicLibrary(): Promise<MusicLibrary>
  musicSearch(query: string): Promise<(MusicTrack & { score: number })[]>
  musicPlay(req: {
    track?: string
    query?: string
    category?: string
    /** A folder path inside the library (an artist or album): all of it, in album order */
    folder?: string
    mode?: MusicMode
  }): Promise<MusicState>
  musicControl(action: MusicAction): Promise<MusicState>
  musicSetMode(mode: MusicMode): Promise<MusicState>
  musicState(): Promise<MusicState>
  /** The player (main window) finished the track, or could not play it */
  musicEnded(failed?: boolean): Promise<void>
  musicPickFolder(): Promise<string | null>
  musicOpenFolder(): Promise<void>
  onMusic(cb: (s: MusicState) => void): () => void
  /** She is speaking somewhere (main window or pet): the music ducks */
  onMusicDuck(cb: (on: boolean) => void): () => void
  /** Change the stage background (also saved in settings) */
  setScene(id: SceneId): Promise<void>
  /** 3D scans (splat scenes) in ~/AI_Avatar/Scenes; changes are broadcast with onScenes */
  scenesList(): Promise<SplatScene[]>
  onScenes(cb: (list: SplatScene[]) => void): () => void
  /** Pick a .spz / .ply / … file and copy it in as a scene (null if cancelled) */
  scenesImport(): Promise<SplatScene | null>
  scenesMeta(id: SplatSceneId): Promise<SplatMeta | null>
  scenesUpdate(id: SplatSceneId, patch: Partial<SplatMeta>): Promise<void>
  /** A JPEG of the stage, saved as the scene's thumbnail */
  scenesThumb(id: SplatSceneId, jpeg: Uint8Array): Promise<void>
  scenesRemove(id: SplatSceneId): Promise<void>
  scenesOpenFolder(): Promise<void>
  /** Pick a file to study (PDF, Markdown, code / text, image) */
  pickDocument(): Promise<string | null>

  /** Study: what a page reads (folder or single file) and its saved layout */
  studyWorkspace(page: string): Promise<StudyWorkspace>
  /** Study: remember the reader's layout (tabs, split, sidebar) with the session */
  studySaveLayout(page: string, layout: StudyLayout): Promise<void>
  /** Study: the entries of a folder of the studied tree ('' = its root) */
  studyList(page: string, dir: string): Promise<StudyEntry[]>
  /** Study: open a file of the page (relative path; single-file sessions: their file) */
  studyOpen(page: string, rel: string): Promise<StudyDoc>
  /** Study: size + mtime stamps of files (null: gone), to catch changes missed while away */
  studyStat(page: string, rels: string[]): Promise<Record<string, string | null>>
  /** Study: watch the page's folder while its reader is shown (changes arrive by onStudyChanged) */
  studyWatch(page: string, on: boolean): Promise<void>
  onStudyChanged(cb: (c: StudyChange) => void): () => void
  /** Study: background indexing of the folder's PDFs / Office files (0 / 0: idle) */
  onStudyIndexing(cb: (s: { page: string; done: number; total: number }) => void): () => void
  /** Study: every file of the page's folder (relative paths), for quick open */
  studyFiles(page: string): Promise<string[]>
  /** Study: find text in the page's files (PDF pages through the index, text files directly) */
  studySearch(page: string, query: string): Promise<StudySearchHit[]>
  /** Study: a file of the page moved (followed by its tab): its annotations move with it */
  studyMoved(page: string, from: string, to: string): Promise<void>
  /** Study: open a file the reader can't show with its default app */
  studyOpenExternal(page: string, rel: string): Promise<void>
  /** Study: a file of the page as a chat attachment (images go to the tutor as pictures) */
  studyAttach(page: string, rel: string): Promise<Attachment>
  /** Study: store the text of every page (the tutor greps it instead of reading the PDF) */
  studyIndex(page: string, rel: string, pages: string[]): Promise<void>
  studySaveAnnotations(doc: string, a: StudyAnnotations): Promise<void>
  /** Study: translate a selection into Traditional Chinese — dictionary for a short term, else Haiku */
  studyTranslate(text: string): Promise<StudyTranslation>
  /**
   * Study: read passages aloud in order, without the usual length limit. `full`: reading the
   * document (pages from–to) — she says a line before and after, then a summary goes to memory.
   * Resolves with how many chunks were read; progress arrives as avatar 'reading' events.
   */
  studyRead(
    page: string,
    rel: string,
    chunks: string[],
    full?: { from: number; to: number }
  ): Promise<number>
  studyStopReading(): Promise<void>
  /** Study: a screenshot of part of the window (CSS pixels), as base64 PNG */
  studyCapture(rect: { x: number; y: number; width: number; height: number }): Promise<string>
  /** Study: write bookmarks, highlights and notes (and optionally a chat digest) as Markdown */
  studyExportNotes(
    page: string,
    rel: string,
    withChat: boolean,
    /** Every annotated file of the folder, a section each */
    folder?: boolean
  ): Promise<string | null>
  /** Files in a chat / study page's own folder (default: the active page), newest first */
  listSessionFiles(page?: string): Promise<SessionFile[]>
  /** Open a file from a chat / study folder with its default app */
  openSessionFile(path: string): Promise<void>
  /** Copy a file from a chat / study folder somewhere the user picks; the chosen path or null */
  saveSessionFileAs(path: string): Promise<string | null>

  tabsList(): Promise<TabsState>
  /** The transcript replay a page sent when it resumed (for windows that missed the event) */
  tabsHistory(id: string): Promise<Extract<ClaudeEvent, { t: 'history' }> | null>
  tabsClose(id: string): Promise<void>
  tabsActivate(id: string): Promise<void>
  /** Put the pages in this order (dragged tabs); kept across restarts */
  tabsReorder(ids: string[]): Promise<void>
  onTabsChanged(cb: (s: TabsState) => void): () => void
  /** Ctrl+W, caught before the window menu could close the window */
  onCloseTabKey(cb: () => void): () => void

  listMcp(): Promise<McpServerInfo[]>
  toggleMcp(name: string, enabled: boolean): Promise<void>
  reconnectMcp(name: string): Promise<void>
  addMcp(req: McpAddRequest): Promise<void>
  removeMcp(name: string, scope?: string): Promise<void>
  listSkills(): Promise<SkillInfo[]>
  createSkill(name: string, description: string): Promise<string>
  listPlugins(): Promise<PluginInfo[]>
  setPluginEnabled(id: string, enabled: boolean): Promise<void>
  /** Restart the current session (resuming it) so extension changes take effect */
  applyExtensions(): Promise<void>
  openPath(path: string): Promise<void>
  /**
   * Work page: continue its conversation in a terminal (`claude --resume`), e.g. for
   * /remote-control, which only exists in the interactive CLI. The app lets go of the session
   * until the next message sent here. Returns the terminal's name.
   */
  openInTerminal(pageId?: string): Promise<string>

  gitStatus(): Promise<GitStatus>
  gitStage(paths: string[]): Promise<void>
  gitUnstage(paths: string[]): Promise<void>
  gitCheckout(branch: string): Promise<void>
  gitFetch(): Promise<string>
  gitPull(): Promise<string>
  gitInit(): Promise<void>
  gitGenerateMessage(): Promise<string>
  gitCommitPush(message: string, push: boolean): Promise<string>

  transcribe(
    audio: ArrayBuffer,
    opts?: { raw?: boolean; beam?: number }
  ): Promise<{ raw: string; text: string }>
  /** Talk mode: on/off (main reads permission requests aloud while on) */
  setTalkActive(on: boolean): Promise<void>
  /** Talk mode was last switched on (the pet / main window takes it over when shown) */
  talkWanted(): Promise<boolean>
  /** The user talked over the avatar: drop what she is saying and anything queued */
  hush(): Promise<void>
  /**
   * Speech probability per 32 ms window of 16 kHz 16-bit PCM (Silero VAD in the STT service);
   * null when the service can't answer (talk mode then falls back to its own detector)
   */
  vadProbs(pcm: ArrayBuffer): Promise<number[] | null>
  /** A spoken line finished playing (or was dropped); the next one may start */
  speechDone(id: string): Promise<void>
  /** Talk-mode cue lines */
  talkCue(key: TalkCue): Promise<void>
  /** Wake-word check: Whisper on the first seconds of an utterance (the service's /wake) */
  wakeCheck(
    audio: ArrayBuffer,
    lang: string,
    prompt: string
  ): Promise<{ text: string; conf: number }>
  getLimits(): Promise<Limits>

  servicesStatus(): Promise<ServiceState[]>
  /** Gemini API key for the app's own calls */
  /** Work / study page engine (Claude / Antigravity / OMP / OpenCode); '' = back to the default */
  setEngine(engine: WorkEngine | '', pageId?: string): Promise<void>
  /** Clear a page's conversation history in-place and start a fresh session on the same folder */
  clearPage(pageId?: string): Promise<void>
  /** Chat page source (Claude / Gemini / local); '' = back to the default */
  setChatSource(source: ChatSource | '', pageId?: string): Promise<void>
  llmKeyStatus(): Promise<LlmKeyStatus>
  llmSetKey(key: string): Promise<LlmKeyStatus>
  /** Gemini models the key can call (empty without a key) */
  llmModels(): Promise<{ id: string; name: string }[]>
  llmTest(): Promise<LlmTestResult>
  serviceControl(name: ServiceName, action: 'start' | 'stop' | 'restart'): Promise<void>
  serviceLogs(name: ServiceName): Promise<string>
  /** TTS and STT together: off stops both and keeps them from starting; resolves when settled */
  setVoiceServices(on: boolean): Promise<void>
  onServices(cb: (s: ServiceState[]) => void): () => void

  usageHistory(count: number, unit?: UsageUnit): Promise<UsageHistory>

  listMemory(): Promise<MemoryFile[]>
  readMemory(path: string): Promise<string>
  writeMemory(path: string, text: string): Promise<void>
  deleteMemory(path: string): Promise<void>
  listHooks(): Promise<{ hooks: HookEntry[]; files: Record<ConfigScope, string> }>
  /** Add (no id) or replace a hook; returns the updated list */
  saveHook(entry: Omit<HookEntry, 'id'>, replaceId?: string): Promise<HookEntry[]>
  deleteHook(id: string): Promise<HookEntry[]>

  /** Rewind the work session to just before a user message (dryRun: only report file changes) */
  rewind(req: RewindRequest): Promise<RewindResult>

  /** Pet mode: a small transparent window with just the avatar */
  togglePet(open?: boolean): Promise<boolean>
  /** 3D stage off: restart the GPU process so its pooled VRAM is freed (false: not done) */
  releaseGpu(): Promise<boolean>
  petOpen(): Promise<boolean>
  onPetChanged(cb: (open: boolean) => void): () => void

  memoryGet(): Promise<MemoryState>
  /** Relationship, instability, questionnaire answers */
  bondGet(): Promise<BondState>
  bondReset(what: 'relationship' | 'instability' | 'answers'): Promise<BondState>
  bondForgetAnswer(id: string): Promise<BondState>
  onBond(cb: (b: BondState) => void): () => void
  /** Answer (or skip, with null) today's question */
  answerQuestion(id: string, answer: string | null): Promise<void>
  /** The boot screen is done (or skipped) */
  bootDone(): Promise<void>
  /** Her opening line is written and voiced (the boot screen waits for it) */
  greetingReady(): Promise<boolean>
  /** Show and speak the daily briefing now (does not count as today's) */
  runBriefing(): Promise<void>
  /** A spending / plan-usage threshold was crossed */
  onBudget(cb: (b: { over: boolean; what: string }) => void): () => void
  /** A notice from main (a backend ran out of quota, small calls moved to a fallback…) */
  onNotice(cb: (n: AppNotice) => void): () => void
  memorySaveFacts(facts: string[]): Promise<MemoryState>
  memoryForgetEpisode(id: string): Promise<MemoryState>
  memorySaveOpinions(opinions: string[]): Promise<MemoryState>
  memoryConsolidate(): Promise<MemoryState>
  memoryClear(what: 'recent' | 'all'): Promise<MemoryState>
  onMemoryChanged(cb: (m: MemoryState) => void): () => void
}
