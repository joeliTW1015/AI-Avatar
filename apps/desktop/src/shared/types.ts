// Types shared by main, preload and renderer. Keep this file free of runtime imports.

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

export type Lang = 'en' | 'zh' | 'ja'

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
    /** Words for English, characters for Chinese/Japanese */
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
  claude: {
    /** Empty = Claude Code's default */
    model: string
    /** Empty = the model's default */
    effort: EffortLevel | ''
    appendSystemPrompt: string
    defaultPermissionMode: PermissionMode
    /** Empty = $AVATAR_CWD or home */
    defaultCwd: string
  }
  chat: {
    /** Model for chat mode; empty = same as claude.model */
    model: string
    /** Empty = same as claude.effort */
    effort: EffortLevel | ''
  }
  ui: {
    /** Slash command names (without "/") shown as one-click chips */
    pinnedCommands: string[]
    /** Eyes and head follow the mouse while idle */
    followCursor: boolean
    /** menu: the game's bright main-menu portrait; studio: plain head-to-waist view */
    stageLook: 'menu' | 'studio'
    /** Desktop notifications while the window is in the background */
    notifications: { permission: boolean; done: boolean }
    /** Pet-mode window size (Wayland gives apps no say over position) */
    pet: { width: number; height: number }
    /** Interface sound effects (synthesized, game-menu style) */
    sfx: { enabled: boolean; volume: number }
  }
  memory: {
    /** Remember things about the user and use them in everything the avatar says */
    enabled: boolean
  }
  services: {
    /** Start local services with the app (only when their endpoint is on this machine) */
    autoStart: { tts: boolean; stt: boolean }
  }
  extensions: {
    /** Skill ids hidden from Claude (applied when a session starts) */
    disabledSkills: string[]
  }
  dictation: {
    enabled: boolean
    language: 'auto' | 'zh' | 'en' | 'ja'
    /** Clean up fillers and add punctuation with a small model */
    polish: boolean
    autoSend: boolean
    endpoint: string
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
}

export interface CharacterConfig {
  name: string
  model: string
  animations: Record<string, string>
  voice: CharacterVoice
  /** Canned lines keyed by trigger (ack, permission, interrupt, tool:<Name>); one is picked at random */
  lines: Record<string, SpokenLine[]>
}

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

/** Normalized events streamed from the Claude session in main to the renderer. */
export type ClaudeEvent =
  | { t: 'init'; sessionId: string; model: string; cwd: string; permissionMode: string }
  | { t: 'busy'; busy: boolean }
  | {
      t: 'user'
      text: string
      attachments?: AttachmentSummary[]
      /** Transcript id of this message (rewind target) */
      uuid?: string
      /** The chain entry before it (a conversation rewind forks there; none for the first) */
      prevUuid?: string
    }
  | { t: 'text-delta'; blockKey: string; text: string }
  | { t: 'text'; blockKey: string; text: string }
  | {
      t: 'tool-use'
      id: string
      name: string
      input: Record<string, unknown>
      parentId: string | null
    }
  | { t: 'tool-result'; toolUseId: string; content: string; isError: boolean }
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
  | { t: 'limits'; fiveHour: LimitWindow | null; week: LimitWindow | null }
  /** Replaces the log with a resumed session's transcript */
  | { t: 'history'; sessionId: string; cwd: string; events: ClaudeEvent[] }
  | { t: 'error'; message: string }

export type PermissionDecision = 'allow' | 'allow-session' | 'deny' | 'explain'

/** Extra data for a permission answer: a reason sent back to Claude, or a mode to switch to. */
export interface PermissionExtra {
  message?: string
  mode?: PermissionMode
}

/** Which Claude session an event or command belongs to: project work, or chatting with the avatar. */
export type SessionMode = 'work' | 'chat'

export interface MemoryEntry {
  ts: number
  who: 'user' | 'chloe'
  mode: SessionMode
  text: string
}

/** The avatar's own memory of the user (separate from Claude Code's). */
export interface MemoryState {
  /** Long-term facts about the user, most important first */
  facts: string[]
  /** Summary of older conversation */
  digest: string
  /** Recent entries, verbatim */
  recent: MemoryEntry[]
  updatedAt: number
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

export interface UsageDay {
  /** YYYY-MM-DD, local time */
  date: string
  costUsd: number
  turns: number
  inputTokens: number
  outputTokens: number
  cacheTokens: number
  /** Of costUsd: the app's own small-model calls (narrator, memory, dictation, git) */
  helperCostUsd: number
}

/** The app's own small-model calls, per purpose */
export interface HelperUsageTotal {
  kind: 'narrator' | 'memory' | 'dictation' | 'git'
  costUsd: number
  calls: number
  inputTokens: number
  outputTokens: number
  cacheTokens: number
}

export interface UsageHistory {
  days: UsageDay[]
  projects: { cwd: string; costUsd: number; turns: number }[]
  helpers: HelperUsageTotal[]
  limits: { ts: number; fiveHour: number | null; week: number | null }[]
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
}

/** One project-work tab (a Claude Code session of its own) */
export interface TabInfo {
  id: string
  cwd: string
  /** Folder name, for labels */
  name: string
  sessionId: string | null
  /** The CLI has run (restored tabs start when first activated) */
  started: boolean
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

export interface AppApi {
  pickDirectory(): Promise<string | null>
  startSession(opts: { cwd: string; resume?: string }): Promise<void>
  send(text: string, attachments?: Attachment[], mode?: SessionMode): Promise<void>
  interrupt(mode?: SessionMode): Promise<void>
  /** Start the chat session if it isn't running */
  chatEnsure(): Promise<void>
  /** Fresh chat: stop the session, wipe the scratch folder, start again */
  chatNew(): Promise<void>
  chatFolder(): Promise<string>
  setPermissionMode(mode: PermissionMode): Promise<void>
  respondPermission(
    reqId: string,
    decision: PermissionDecision,
    extra?: PermissionExtra
  ): Promise<void>
  getCharacter(): Promise<CharacterInfo>
  getDefaultCwd(): Promise<string>
  /** `tab`: the work tab an event came from (absent for chat) */
  onClaudeEvent(cb: (ev: ClaudeEvent, src: SessionMode, tab?: string) => void): () => void
  onAvatarEvent(cb: (ev: AvatarEvent) => void): () => void

  getSettings(): Promise<AppSettings>
  updateSettings(patch: SettingsPatch): Promise<AppSettings>
  defaultPromptTemplate(): Promise<string>
  onSettingsChanged(cb: (s: AppSettings) => void): () => void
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

  setModel(model: string, mode?: SessionMode): Promise<void>
  getCapabilities(): Promise<{ models: ModelOption[]; commands: CommandInfo[] } | null>
  setEffort(effort: EffortLevel | '', mode?: SessionMode): Promise<void>
  pickAttachments(): Promise<Attachment[]>
  /** Read a dropped file by path (use getPathForFile first) */
  readAttachment(path: string): Promise<Attachment>
  getPathForFile(file: File): string
  listSessions(): Promise<SessionSummary[]>
  /** Open a stored session in the active tab, or in a new tab */
  openSession(id: string, cwd: string, newTab?: boolean): Promise<void>

  tabsList(): Promise<TabsState>
  /** The transcript replay a tab sent when it resumed (for windows that missed the event) */
  tabsHistory(id: string): Promise<Extract<ClaudeEvent, { t: 'history' }> | null>
  /** New tab in `cwd` (default: the active tab's folder); returns its id */
  tabsNew(cwd?: string): Promise<string>
  tabsClose(id: string): Promise<void>
  tabsActivate(id: string): Promise<void>
  onTabsChanged(cb: (s: TabsState) => void): () => void
  /** Ctrl+W, caught before the window menu could close the window */
  onCloseTabKey(cb: () => void): () => void
  renameSession(id: string, title: string, cwd: string): Promise<void>
  deleteSession(id: string, cwd: string): Promise<void>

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
  talkCue(key: 'talkOff' | 'needsClick' | 'sayAllowOrDeny'): Promise<void>
  getLimits(): Promise<Limits>

  servicesStatus(): Promise<ServiceState[]>
  serviceControl(name: ServiceName, action: 'start' | 'stop' | 'restart'): Promise<void>
  serviceLogs(name: ServiceName): Promise<string>
  onServices(cb: (s: ServiceState[]) => void): () => void

  usageHistory(days: number): Promise<UsageHistory>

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
  petOpen(): Promise<boolean>
  onPetChanged(cb: (open: boolean) => void): () => void

  memoryGet(): Promise<MemoryState>
  memorySaveFacts(facts: string[]): Promise<MemoryState>
  memoryConsolidate(): Promise<MemoryState>
  memoryClear(what: 'recent' | 'all'): Promise<MemoryState>
  onMemoryChanged(cb: (m: MemoryState) => void): () => void
}
