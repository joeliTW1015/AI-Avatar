// Types shared by main, preload and renderer. Keep this file free of runtime imports.

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions'

export type Emotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'relaxed' | 'thinking'

export type AvatarMotion = 'none' | 'greeting' | 'peaceSign' | 'modelPose'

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
  }
  narrator: {
    enabled: boolean
    model: string
    promptTemplate: string
    /** Words for English, characters for Chinese/Japanese */
    maxSpeech: number
    maxSubtitle: number
    toolLineGapSec: number
    speakOn: { ack: boolean; tools: boolean; permission: boolean; summary: boolean }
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
  ui: {
    /** Slash command names (without "/") shown as one-click chips */
    pinnedCommands: string[]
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
  | { t: 'user'; text: string; attachments?: AttachmentSummary[] }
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
    }
  | { t: 'context'; used: number; max: number }
  | { t: 'capabilities'; models: ModelOption[]; commands: CommandInfo[] }
  /** Plan usage windows; null when the account has no plan limits */
  | { t: 'limits'; fiveHour: LimitWindow | null; week: LimitWindow | null }
  /** Replaces the log with a resumed session's transcript */
  | { t: 'history'; sessionId: string; cwd: string; events: ClaudeEvent[] }
  | { t: 'error'; message: string }

export type PermissionDecision = 'allow' | 'allow-session' | 'deny' | 'explain'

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
    }
  | { t: 'emotion'; emotion: Emotion }
  | { t: 'tts-status'; ok: boolean; detail: string }

export interface CharacterInfo {
  name: string
  /** URL (avatar:// protocol) of the VRM model */
  modelUrl: string
  animations: Record<string, string>
}

export interface AppApi {
  pickDirectory(): Promise<string | null>
  startSession(opts: { cwd: string; resume?: string }): Promise<void>
  send(text: string, attachments?: Attachment[]): Promise<void>
  interrupt(): Promise<void>
  setPermissionMode(mode: PermissionMode): Promise<void>
  respondPermission(reqId: string, decision: PermissionDecision): Promise<void>
  getCharacter(): Promise<CharacterInfo>
  getDefaultCwd(): Promise<string>
  onClaudeEvent(cb: (ev: ClaudeEvent) => void): () => void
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

  setModel(model: string): Promise<void>
  getCapabilities(): Promise<{ models: ModelOption[]; commands: CommandInfo[] } | null>
  setEffort(effort: EffortLevel | ''): Promise<void>
  pickAttachments(): Promise<Attachment[]>
  /** Read a dropped file by path (use getPathForFile first) */
  readAttachment(path: string): Promise<Attachment>
  getPathForFile(file: File): string
  listSessions(): Promise<SessionSummary[]>
  openSession(id: string, cwd: string): Promise<void>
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

  transcribe(audio: ArrayBuffer): Promise<{ raw: string; text: string }>
  getLimits(): Promise<{ fiveHour: LimitWindow | null; week: LimitWindow | null }>
}
