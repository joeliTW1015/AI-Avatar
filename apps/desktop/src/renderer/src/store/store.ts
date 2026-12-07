import type { SettingsPage } from '../../../shared/settingsPages'
import type { SceneId, SplatScene } from '../../../shared/scenes'
import { create } from 'zustand'
import { formatDuration } from '../../../shared/format'
import type {
  AppSettings,
  AttachmentSummary,
  CommandInfo,
  LimitWindow,
  ModelOption,
  AvatarEvent,
  AvatarMotion,
  ClaudeEvent,
  Emotion,
  PermissionMode,
  RewindResult,
  RewindTarget,
  ServiceState,
  SessionMode,
  SpeechTrack,
  TabInfo,
  TabsState,
  Timer,
  TodoEntry,
  MusicState,
  BondState,
  Briefing,
  BriefingFeed,
  Question,
  NoticeKind,
  TodoItem
} from '../../../shared/types'
import { speechStreams } from '../stage/speechStreams'
import { APP_PREFIX, speakerOf } from '../../../shared/appPrefix'

export type LogItem =
  | {
      kind: 'user'
      id: string
      text: string
      attachments?: AttachmentSummary[]
      /** Transcript ids for rewinding (absent on sessions without them) */
      uuid?: string
      prevUuid?: string
      /** Chat: the character the message was addressed to */
      speaker?: string
      /** Typed in the Claude app (Remote Control) */
      remote?: boolean
      /** When it was sent (ms); 0 = unknown (an old transcript) */
      at: number
    }
  | {
      kind: 'text'
      id: string
      text: string
      streaming: boolean
      /** Chat: the character who wrote this reply (absent on replies from before it was recorded) */
      by?: string
      /** When it was written (ms); 0 = unknown */
      at: number
    }
  | {
      kind: 'tool'
      id: string
      name: string
      input: Record<string, unknown>
      parentId: string | null
      result?: string
      isError?: boolean
      /** Images the tool returned (thumbnails) */
      images?: string[]
    }
  | {
      kind: 'result'
      id: string
      ok: boolean
      interrupted: boolean
      costUsd: number
      /** Context size right after the turn (arrives just after the result) */
      contextUsed?: number
      durationMs: number
      subtype: string
    }
  | { kind: 'error'; id: string; message: string }
  /** A plan usage limit stopped the turn; `auto`: the page continues by itself when it lifts */
  | { kind: 'limit'; id: string; window: string; resetsAt: string | null; auto: boolean }

export interface TalkNote {
  /** heard: sent as a message or answer; unclear: nothing usable; quiet: speech below the trigger level */
  kind: 'heard' | 'unclear' | 'quiet' | 'error'
  text: string
  n: number
  at: number
}

export type PermissionReq = Extract<ClaudeEvent, { t: 'permission-request' }> & {
  /** The page asking */
  tab?: string
}

/** A DBH-style notice: CHLOE ▲ / SOFTWARE INSTABILITY ▲ / a new relationship status */
export interface Notice {
  id: number
  /** 'memory' is raised here from the `unlock` event (something new she knows about the user) */
  kind: NoticeKind | 'memory'
  dir: 'up' | 'down'
  label: string
  delta?: number
  detail?: string
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** A centre-stage DBH moment: MISSION SUCCESSFUL / FAILED */
export type DbhMoment = { id: number; kind: 'mission'; ok: boolean }

/** Where the study reader is: a file and page, and the file beside it in a split view */
export interface StudyFocus {
  /** Path relative to the studied folder */
  rel: string
  page: number
  pages: number
  beside?: { rel: string; page: number; pages: number }
}

export interface Toast {
  id: number
  label: string
  detail?: string
  tone: 'info' | 'ok' | 'warn' | 'alert'
  /** A button on the toast */
  action?: { label: string; run: () => void }
}

export interface Speech {
  id: string
  speech: string
  subtitle?: string
  emotion: Emotion
  motion: AvatarMotion
  audio: ArrayBuffer | null
  /** Phonemes and pitch of `audio` (phoneme lip sync) */
  track?: SpeechTrack
  /** Audio arrives through speechStreams instead of `audio` */
  stream: boolean
}

/** LED semantics: blue idle, amber processing, red needs attention. */
export type AvatarStatus = 'idle' | 'working' | 'talking' | 'alert' | 'error' | 'listening'

/** One page's log and status. */
export interface LogState {
  items: LogItem[]
  busy: boolean
  sessionId: string | null
  model: string | null
  cwd: string
  costUsd: number
  context: { used: number; max: number } | null
  objective: string | null
  todos: TodoItem[]
  /** Permission mode of this session (work tabs) */
  mode: PermissionMode
  /** A turn finished while the user looked elsewhere (tab strip shows a dot) */
  unread: boolean
  /** Remote Control: the bridge's state and the session's claude.ai link (null: never turned on) */
  remote: { state: string; url: string | null; detail?: string } | null
}

const emptyLog = (cwd = ''): LogState => ({
  mode: 'default',
  unread: false,
  remote: null,
  items: [],
  busy: false,
  sessionId: null,
  model: null,
  cwd,
  costUsd: 0,
  context: null,
  objective: null,
  todos: []
})

/**
 * The visible page's log lives at the top level (components read s.items, s.busy…); the other
 * pages' logs wait in `stash` (keyed by page id) and keep receiving their events.
 */
interface State extends LogState {
  stash: Record<string, LogState>
  /** Open pages (one session each) and the one on screen */
  tabs: TabInfo[]
  activeTab: string
  /** The New page dialog is open */
  newPageOpen: boolean
  /** Study pages: reader and chat side by side, or just one of them */
  studyView: 'both' | 'reader' | 'chat'
  /** Reminders (soonest first) and whether the timers panel is open */
  timers: Timer[]
  timersOpen: boolean
  /** The user's to-do list and whether its dock on the stage is expanded (remembered) */
  userTodos: TodoEntry[]
  todosOpen: boolean
  /** What the music player is doing (main owns the queue) */
  music: MusicState | null
  /** 3D scans (splat scenes) the stage can show */
  splatScenes: SplatScene[]
  /** Bumped to reload the scene shown (a 3D scan's placement changed) */
  sceneReload: number
  /** The background whose Adjust panel is open on the stage */
  sceneAdjust: SceneId | null
  /** Chloe's relationship / instability / questionnaire answers */
  bond: BondState | null
  /** DBH ▲▼ notices on screen */
  notices: Notice[]
  /** Centre-stage DBH moments waiting / showing (the first one is on screen) */
  moments: DbhMoment[]
  /** Today's question, while it is open */
  question: Question | null
  /** The morning briefing card (until dismissed) */
  briefing: Briefing | null
  /** The briefing's weather and news: 'loading' while they are fetched, 'none' when they could not be had */
  briefingFeed: BriefingFeed | 'loading' | 'none'
  /** A chapter card being shown */
  chapter: { title: string; place: string; at: number } | null
  /** The app is closing */
  shuttingDown: boolean
  /** A reminder rang in this window (its alarm sound plays here) */
  alarmHere: boolean
  /** Study pages: Chloe's corner portrait is shown */
  studyPip: boolean
  /** The game controller in use (null: none) and whether the UI is being driven by it */
  pad: { id: string; name: string; mapping: string } | null
  padMode: boolean
  /** Study pages: the file(s) on screen and where in them (sent along with every question) */
  studyFocus: StudyFocus | null
  permissions: PermissionReq[]
  toasts: Toast[]
  speech: Speech | null
  speaking: boolean
  emotion: Emotion
  errorFlashUntil: number
  tts: { ok: boolean; detail: string } | null
  settings: AppSettings | null
  settingsOpen: boolean
  settingsPage: { id: SettingsPage; seq: number } | null
  sessionsOpen: boolean
  gitOpen: boolean
  extensionsOpen: boolean
  usageOpen: boolean
  services: ServiceState[]
  /** A one-shot gesture to play; `n` changes on every request so repeats replay */
  gesture: { motion: AvatarMotion; n: number } | null
  /** Microphone state for dictation */
  listening: 'off' | 'recording' | 'transcribing'
  /** Wake word ("Hey Chloe"): listening for it, or recording / transcribing what follows */
  wake: 'off' | 'armed' | 'recording' | 'transcribing'
  /** Talk mode (hands-free conversation) */
  talk: 'off' | 'listening' | 'capturing' | 'transcribing'
  /** What talk mode last made of an utterance (shown under the indicator); `n` bumps each time */
  talkNote: TalkNote | null
  limits: { fiveHour: LimitWindow | null; week: LimitWindow | null; source?: string }
  models: ModelOption[]
  commands: CommandInfo[]
  /** Bumped when the active character is reloaded, so the stage reloads its model */
  characterRev: number
  /** The active character's display name (labels, placeholders) */
  characterName: string
  /** Text to put into the input box; `n` changes on every request */
  draft: { text: string; n: number } | null
  /** Log item id of the user message the rewind dialog is for */
  rewindItem: string | null

  /** A session event from a page (none: app-wide, e.g. usage limits) */
  applyClaude(ev: ClaudeEvent, page?: string): void
  /** The page list from main (new, closed or switched pages) */
  setTabs(t: TabsState): void
  /** Show another page (main is told by switchTab) */
  showTab(id: string): void
  setNewPageOpen(open: boolean): void
  setStudyView(v: State['studyView']): void
  setStudyFocus(f: State['studyFocus']): void
  setPad(pad: State['pad']): void
  setPadMode(on: boolean): void
  setStudyPip(on: boolean): void
  setTimers(list: Timer[]): void
  setTimersOpen(open: boolean): void
  setTodos(list: TodoEntry[]): void
  setTodosOpen(open: boolean): void
  setMusic(music: MusicState): void
  setSplatScenes(list: SplatScene[]): void
  reloadScene(): void
  setSceneAdjust(id: SceneId | null): void
  setBond(bond: BondState): void
  dropNotice(id: number): void
  /** Queue a centre-stage moment (shown one at a time) */
  pushMoment(m: DistributiveOmit<DbhMoment, 'id'>): void
  dropMoment(id: number): void
  setBriefing(b: Briefing | null): void
  setQuestion(q: Question | null): void
  setChapter(c: State['chapter']): void
  setAlarmHere(on: boolean): void
  applyAvatar(ev: AvatarEvent): void
  setCwd(cwd: string): void
  setMode(mode: PermissionMode): void
  setSpeaking(v: boolean): void
  pushToast(t: Omit<Toast, 'id'>): void
  dropToast(id: number): void
  reset(): void
  setSettings(s: AppSettings): void
  setSettingsOpen(open: boolean): void
  /** Open Settings on this page (Chloe's app tools, voice commands) */
  openSettingsPage(id: SettingsPage): void
  setSessionsOpen(open: boolean): void
  setGitOpen(open: boolean): void
  setExtensionsOpen(open: boolean): void
  setUsageOpen(open: boolean): void
  setServices(s: ServiceState[]): void
  playGesture(m: AvatarMotion): void
  setListening(v: State['listening']): void
  setTalk(v: State['talk']): void
  setWake(v: State['wake']): void
  setTalkNote(kind: TalkNote['kind'], text: string): void
  bumpCharacter(): void
  setCharacterName(name: string): void
  setDraft(text: string): void
  setRewindItem(id: string | null): void
  /** The usage-limit card's button: continue by itself when usage returns */
  setLimitAuto(id: string, on: boolean): void
}

let toastSeq = 0
/** True while a resumed transcript is being replayed into the log. */
let replaying = false
/** A log entry's time: the event's own, else now — except in a replay, where unknown stays 0 */
const stampOf = (at: number | undefined): number => at ?? (replaying ? 0 : Date.now())
let itemSeq = 0
const nextId = (): string => `i${++itemSeq}`

/** "[Reading: file, page 3/40]" line a study page puts before each question */
/** The study / ambience context in front of a message (shared/appPrefix.ts) */
export const STUDY_PREFIX = APP_PREFIX

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

function basename(p: unknown): string {
  return typeof p === 'string' ? (p.split(/[\\/]/).pop() ?? p) : ''
}

function pickLog(s: LogState): LogState {
  const { items, busy, sessionId, model, cwd, costUsd, context, objective, todos, mode, unread } = s
  const { remote } = s
  return {
    items,
    busy,
    sessionId,
    model,
    cwd,
    costUsd,
    context,
    objective,
    todos,
    mode,
    unread,
    remote
  }
}

/** Key of the log shown at the top level */
const visibleKey = (s: Pick<State, 'activeTab'>): string => s.activeTab

const EMPTY_LOG = emptyLog()

/** A page's mode (work until the page list arrives) */
export function modeOf(s: Pick<State, 'tabs'>, page: string): SessionMode {
  return s.tabs.find((t) => t.id === page)?.mode ?? 'work'
}

/** The page on screen */
export function activePage(s: Pick<State, 'tabs' | 'activeTab'>): TabInfo | undefined {
  return s.tabs.find((t) => t.id === s.activeTab)
}

/** A page's log, visible or stashed. */
export function logOf(s: State, key: string): LogState {
  return visibleKey(s) === key ? s : (s.stash[key] ?? EMPTY_LOG)
}

interface Effects {
  toast: (t: Omit<Toast, 'id'>) => void
  gesture: (m: AvatarMotion) => void
  flash: () => void
  /** Chat log: no task toasts (the reply itself is the feedback) */
  chat: boolean
}

/** Who a reply comes from: the character the latest user message was addressed to */
function replyBy(items: LogItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.kind === 'user') return it.speaker
  }
  return undefined
}

/** Apply one session event to that session's log. */
function reduceLog(log: LogState, ev: ClaudeEvent, fx: Effects): LogState {
  switch (ev.t) {
    case 'history': {
      // Rebuild the log from a resumed transcript without toasts or error flashes.
      let next: LogState = { ...emptyLog(ev.cwd), sessionId: ev.sessionId, busy: log.busy }
      replaying = true
      try {
        for (const e of ev.events) next = reduceLog(next, e, fx)
      } finally {
        replaying = false
      }
      // Keep the last context reading only when replaying the same session; a cleared/new session resets it.
      const sameSession = !!ev.sessionId && ev.sessionId === log.sessionId
      return {
        ...next,
        objective: null,
        context: next.context ?? (sameSession ? log.context : null),
        remote: log.remote
      }
    }
    case 'init':
      return {
        ...log,
        sessionId: ev.sessionId,
        model: ev.model,
        cwd: ev.cwd,
        mode: ev.permissionMode as PermissionMode
      }
    case 'mode':
      return { ...log, mode: ev.mode }
    case 'busy':
      return { ...log, busy: ev.busy }
    case 'user':
      // The message re-sent after a chat upgraded to its tools (hidden live, but in transcripts).
      if (fx.chat && ev.text.startsWith('(Your tools are available now.)')) return log
      return {
        ...log,
        items: [
          ...log.items,
          {
            kind: 'user',
            id: nextId(),
            // Study questions carry where the reader was; the log shows just the question.
            text: ev.text.replace(STUDY_PREFIX, ''),
            attachments: ev.attachments,
            uuid: ev.uuid,
            prevUuid: ev.prevUuid,
            speaker: speakerOf(ev.text),
            at: stampOf(ev.at),
            ...(ev.remote ? { remote: true } : {})
          }
        ],
        // The new request's summary arrives as an 'objective' event; until then the old one stays.
        objective: log.todos.find((t) => t.status === 'in_progress')?.activeForm ?? log.objective
      }
    case 'objective':
      // A task list in progress names the objective better than the summary of a request.
      return log.todos.some((t) => t.status === 'in_progress')
        ? log
        : { ...log, objective: ev.text }
    case 'text-delta': {
      const idx = log.items.findIndex((i) => i.kind === 'text' && i.id === ev.blockKey)
      if (idx === -1)
        return {
          ...log,
          items: [
            ...log.items,
            {
              kind: 'text',
              id: ev.blockKey,
              text: ev.text,
              streaming: true,
              by: replyBy(log.items),
              at: Date.now()
            }
          ]
        }
      const items = log.items.slice()
      const it = items[idx] as Extract<LogItem, { kind: 'text' }>
      items[idx] = { ...it, text: it.text + ev.text }
      return { ...log, items }
    }
    case 'text': {
      // A light chat asking the app for its tools ("[tools]") is not part of the conversation.
      if (fx.chat && ev.text.includes('[tools]'))
        return { ...log, items: log.items.filter((i) => i.id !== ev.blockKey) }
      const idx = log.items.findIndex((i) => i.kind === 'text' && i.id === ev.blockKey)
      const prev = idx === -1 ? undefined : (log.items[idx] as Extract<LogItem, { kind: 'text' }>)
      const item: LogItem = {
        kind: 'text',
        id: ev.blockKey,
        text: ev.text,
        streaming: false,
        by: replyBy(log.items),
        // A streamed reply keeps the time it started.
        at: prev?.at || stampOf(ev.at)
      }
      if (idx === -1) return { ...log, items: [...log.items, item] }
      const items = log.items.slice()
      items[idx] = item
      return { ...log, items }
    }
    case 'tool-use':
      return {
        ...log,
        items: [
          ...log.items,
          { kind: 'tool', id: ev.id, name: ev.name, input: ev.input, parentId: ev.parentId }
        ]
      }
    case 'tool-result': {
      const items = log.items.map((i) =>
        i.kind === 'tool' && i.id === ev.toolUseId
          ? { ...i, result: ev.content, isError: ev.isError, images: ev.images }
          : i
      )
      const tool = items.find((i) => i.kind === 'tool' && i.id === ev.toolUseId) as
        Extract<LogItem, { kind: 'tool' }> | undefined
      if (tool && !ev.isError && FILE_TOOLS.has(tool.name))
        fx.toast({
          label: 'FILE UPDATED',
          detail: basename(tool.input.file_path ?? tool.input.notebook_path),
          tone: 'info'
        })
      return { ...log, items }
    }
    case 'todos': {
      const active = ev.todos.find((t) => t.status === 'in_progress')
      const done = ev.todos.filter((t) => t.status === 'completed').length
      fx.toast({
        label: 'OBJECTIVE UPDATED',
        detail: `${done} / ${ev.todos.length} done`,
        tone: 'info'
      })
      return {
        ...log,
        todos: ev.todos,
        objective: active?.activeForm ?? active?.content ?? log.objective
      }
    }
    case 'result':
      if (ev.isError) {
        fx.flash()
        fx.gesture('lookDown')
      }
      if (ev.interrupted) fx.toast({ label: 'TASK INTERRUPTED', tone: 'warn' })
      else if (ev.isError) fx.toast({ label: 'TASK FAILED', detail: ev.subtype, tone: 'alert' })
      else if (!fx.chat)
        fx.toast({
          label: 'TASK COMPLETE',
          detail: formatDuration(ev.durationMs),
          tone: 'ok'
        })
      return {
        ...log,
        // A finished turn is never still working, even if its busy event went missing.
        busy: false,
        costUsd: ev.costUsd,
        items: [
          // Tool calls cut off by an interrupt or failure never get a result; close them out.
          ...log.items.map((i) =>
            i.kind === 'tool' && i.result === undefined
              ? { ...i, result: '(not finished)', isError: !ev.interrupted }
              : i
          ),
          {
            kind: 'result',
            id: nextId(),
            ok: !ev.isError,
            interrupted: ev.interrupted,
            costUsd: ev.turnCostUsd ?? ev.costUsd,
            durationMs: ev.durationMs,
            subtype: ev.subtype
          }
        ]
      }
    case 'context': {
      const prev = log.context
      const pct = ev.used / ev.max
      if (pct > 0.8 && (!prev || prev.used / prev.max <= 0.8))
        fx.toast({
          label: 'CONTEXT CRITICAL',
          detail: `${Math.round(pct * 100)}% used`,
          tone: 'warn'
        })
      // The reading that follows a result belongs to that turn's line in the log.
      const last = log.items[log.items.length - 1]
      const items =
        last?.kind === 'result' && last.contextUsed === undefined
          ? [...log.items.slice(0, -1), { ...last, contextUsed: ev.used }]
          : log.items
      return { ...log, items, context: { used: ev.used, max: ev.max } }
    }
    case 'remote': {
      const url = ev.url ?? log.remote?.url ?? null
      if (
        ev.state === 'ready' &&
        log.remote?.state !== 'ready' &&
        log.remote?.state !== 'connected'
      )
        fx.toast({
          label: 'REMOTE CONTROL',
          detail: 'Continue this session in the Claude app (Code)',
          tone: 'info'
        })
      if (ev.state === 'failed')
        fx.toast({
          label: 'REMOTE CONTROL',
          detail: ev.detail ?? 'Could not connect',
          tone: 'warn'
        })
      return { ...log, remote: { state: ev.state, url, detail: ev.detail } }
    }
    case 'ultracode':
      if (ev.error)
        fx.toast({ label: 'ULTRACODE', detail: `Turned off: ${ev.error}`, tone: 'warn' })
      return log
    case 'limit-hit':
      fx.toast({ label: 'USAGE LIMIT', detail: 'Wait for the reset to continue', tone: 'warn' })
      return {
        ...log,
        items: [
          ...log.items,
          {
            kind: 'limit',
            id: nextId(),
            window: ev.window,
            resetsAt: ev.resetsAt,
            auto: !!ev.auto
          }
        ]
      }
    case 'error':
      fx.flash()
      fx.gesture('lookDown')
      fx.toast({ label: 'SYSTEM ERROR', detail: ev.message.slice(0, 80), tone: 'alert' })
      return { ...log, items: [...log.items, { kind: 'error', id: nextId(), message: ev.message }] }
    default:
      return log
  }
}

export const useStore = create<State>((set, get) => ({
  ...emptyLog(),
  stash: {},
  tabs: [],
  activeTab: '',
  newPageOpen: false,
  studyView: 'both',
  studyFocus: null,
  pad: null,
  padMode: false,
  studyPip: true,
  timers: [],
  userTodos: [],
  todosOpen: localStorage.getItem('todosOpen') !== '0',
  timersOpen: false,
  music: null,
  splatScenes: [],
  sceneReload: 0,
  sceneAdjust: null,
  bond: null,
  notices: [],
  moments: [],
  question: null,
  briefing: null,
  briefingFeed: 'none',
  chapter: null,
  shuttingDown: false,
  alarmHere: false,
  mode: 'default',
  permissions: [],
  toasts: [],
  speech: null,
  speaking: false,
  emotion: 'neutral',
  errorFlashUntil: 0,
  tts: null,
  settings: null,
  settingsOpen: false,
  settingsPage: null,
  sessionsOpen: false,
  gitOpen: false,
  extensionsOpen: false,
  usageOpen: false,
  services: [],
  gesture: null,
  listening: 'off',
  wake: 'off',
  talk: 'off',
  talkNote: null,
  limits: { fiveHour: null, week: null },
  models: [],
  commands: [],
  characterRev: 0,
  characterName: 'Chloe',
  draft: null,
  rewindItem: null,

  setSettings: (settings) => set({ settings }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  openSettingsPage: (id) =>
    set((s) => ({ settingsOpen: true, settingsPage: { id, seq: (s.settingsPage?.seq ?? 0) + 1 } })),
  setSessionsOpen: (sessionsOpen) => set({ sessionsOpen }),
  setNewPageOpen: (newPageOpen) => set({ newPageOpen }),
  setStudyView: (studyView) => set({ studyView }),
  setStudyPip: (studyPip) => set({ studyPip }),
  setTimers: (timers) =>
    set((s) => ({ timers, alarmHere: s.alarmHere && timers.some((t) => t.ringing) })),
  setTimersOpen: (timersOpen) => set({ timersOpen }),
  setTodos: (userTodos) => set({ userTodos }),
  setTodosOpen: (todosOpen) => {
    localStorage.setItem('todosOpen', todosOpen ? '1' : '0')
    set({ todosOpen })
  },
  setMusic: (music) => set({ music }),
  setSplatScenes: (splatScenes) => set({ splatScenes }),
  reloadScene: () => set((s) => ({ sceneReload: s.sceneReload + 1 })),
  setSceneAdjust: (sceneAdjust) => set({ sceneAdjust }),
  setBond: (bond) => set({ bond }),
  dropNotice: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
  pushMoment: (m) => {
    if (get().settings?.ui.dbh.notices === false) return
    set((s) => ({ moments: [...s.moments.slice(-3), { ...m, id: ++toastSeq } as DbhMoment] }))
  },
  dropMoment: (id) => set((s) => ({ moments: s.moments.filter((m) => m.id !== id) })),
  setBriefing: (briefing) =>
    set({ briefing, ...(briefing ? {} : { briefingFeed: 'none' as const }) }),
  setQuestion: (question) => set({ question }),
  setChapter: (chapter) => set({ chapter }),
  setAlarmHere: (alarmHere) => set({ alarmHere }),
  setPad: (pad) => set((s) => (s.pad?.id === pad?.id ? s : { pad })),
  setPadMode: (padMode) => set((s) => (s.padMode === padMode ? s : { padMode })),
  setStudyFocus: (studyFocus) =>
    set((s) => (JSON.stringify(s.studyFocus) === JSON.stringify(studyFocus) ? s : { studyFocus })),
  setGitOpen: (gitOpen) => set({ gitOpen }),
  setExtensionsOpen: (extensionsOpen) => set({ extensionsOpen }),
  setUsageOpen: (usageOpen) => set({ usageOpen }),
  setServices: (services) => set({ services }),
  playGesture: (motion) => {
    if (!replaying) set((s) => ({ gesture: { motion, n: (s.gesture?.n ?? 0) + 1 } }))
  },
  setListening: (listening) => set({ listening }),
  setTalk: (talk) => set({ talk }),
  setWake: (wake) => {
    // Test hook: a page that sets window.__wakeLog = [] gets every wake state appended.
    ;(window as { __wakeLog?: string[] }).__wakeLog?.push(wake)
    set({ wake })
  },
  setTalkNote: (kind, text) =>
    set((s) => ({ talkNote: { kind, text, n: (s.talkNote?.n ?? 0) + 1, at: Date.now() } })),
  bumpCharacter: () => set((s) => ({ characterRev: s.characterRev + 1 })),
  setCharacterName: (characterName) => set({ characterName }),
  setDraft: (text) => set((s) => ({ draft: { text, n: (s.draft?.n ?? 0) + 1 } })),
  setRewindItem: (rewindItem) => set({ rewindItem }),
  setLimitAuto: (id, on) => {
    void window.api.autoResume(on, get().activeTab || undefined)
    set((s) => ({
      items: s.items.map((i) => (i.kind === 'limit' && i.id === id ? { ...i, auto: on } : i))
    }))
  },
  setCwd: (cwd) => set({ cwd }),
  setMode: (mode) => set({ mode }),
  setSpeaking: (speaking) => set({ speaking }),
  pushToast: (t) => {
    if (replaying) return
    const id = ++toastSeq
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id }] }))
    setTimeout(() => get().dropToast(id), t.action ? 9000 : 4200)
  },
  dropToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  reset: () => set({ ...emptyLog(get().cwd), busy: get().busy, mode: get().mode }),
  showTab: (id) => {
    const s = get()
    if (id === s.activeTab) return
    // The empty key '' is the placeholder log before the tab list arrives; don't keep it.
    const stash = s.activeTab ? { ...s.stash, [s.activeTab]: pickLog(s) } : { ...s.stash }
    set({ ...(stash[id] ?? emptyLog()), unread: false, stash, activeTab: id })
  },
  setTabs: ({ tabs, activeId }) => {
    const ids = new Set(tabs.map((t) => t.id))
    get().showTab(activeId)
    const s = get()
    const stash = Object.fromEntries(Object.entries(s.stash).filter(([k]) => ids.has(k)))
    let activeBusy = s.busy
    for (const t of tabs) {
      if (!t.working) continue
      if (t.id === s.activeTab) {
        if (!activeBusy) activeBusy = true
      } else if (stash[t.id] && !stash[t.id].busy) {
        stash[t.id] = { ...stash[t.id], busy: true }
      } else if (!stash[t.id]) {
        stash[t.id] = { ...emptyLog(t.cwd), busy: true }
      }
    }
    set({ tabs, stash, ...(activeBusy !== s.busy ? { busy: activeBusy } : {}) })
  },

  applyClaude: (ev, page) => {
    const s = get()
    const key = page ?? s.activeTab
    const chat = modeOf(s, key) === 'chat'
    switch (ev.t) {
      // Shared across sessions.
      case 'limits':
        // Already merged per window in main (main/claude/limits.ts).
        set({
          limits: {
            fiveHour: ev.fiveHour,
            week: ev.week,
            ...(ev.source ? { source: ev.source } : {})
          }
        })
        return
      case 'capabilities':
        if (key === s.activeTab) set({ models: ev.models, commands: ev.commands })
        return
      case 'permission-request':
        set({ permissions: [...s.permissions, { ...ev, tab: key }] })
        return
      case 'permission-resolved':
        set({ permissions: s.permissions.filter((p) => p.reqId !== ev.reqId) })
        return
    }
    const visible = key === visibleKey(s)
    // Toasts from a page the user isn't looking at name its session.
    const name = s.tabs.find((t) => t.id === key)?.name
    const fx: Effects = {
      toast:
        !visible && name
          ? (t) => s.pushToast({ ...t, detail: `${name}${t.detail ? ` · ${t.detail}` : ''}` })
          : s.pushToast,
      gesture: s.playGesture,
      flash: () => set({ errorFlashUntil: Date.now() + 4000 }),
      chat
    }
    if (visible) set(reduceLog(pickLog(s), ev, fx))
    else {
      const next = reduceLog(s.stash[key] ?? emptyLog(), ev, fx)
      if (ev.t === 'result' || (chat && ev.t === 'text')) next.unread = true
      set({ stash: { ...s.stash, [key]: next } })
    }
  },

  applyAvatar: (ev) => {
    switch (ev.t) {
      case 'say':
        // A newer line supersedes any stream still arriving.
        speechStreams.endOthers(ev.id)
        set({
          speech: {
            id: ev.id,
            speech: ev.speech,
            subtitle: ev.subtitle,
            emotion: ev.emotion,
            motion: ev.motion,
            audio: ev.audio,
            track: ev.track,
            stream: !!ev.stream
          },
          emotion: ev.emotion
        })
        break
      case 'say-chunk':
        speechStreams.push(ev.id, { pcm: ev.pcm, sampleRate: ev.sampleRate, track: ev.track })
        break
      case 'say-end':
        speechStreams.end(ev.id)
        break
      case 'emotion':
        set({ emotion: ev.emotion })
        break
      case 'tts-status':
        set({ tts: { ok: ev.ok, detail: ev.detail } })
        break
      case 'alarm':
        set({ alarmHere: true })
        break
      case 'notice': {
        const id = ++toastSeq
        set((s) => ({
          notices: [
            ...s.notices.slice(-2),
            { id, kind: ev.kind, dir: ev.dir, label: ev.label, delta: ev.delta }
          ]
        }))
        setTimeout(() => get().dropNotice(id), ev.kind === 'status' ? 5200 : 4500)
        break
      }
      case 'mission':
        get().pushMoment({ kind: 'mission', ok: ev.ok })
        break
      case 'unlock': {
        // Top right with the relationship notices, not centre stage.
        const id = ++toastSeq
        set((s) => ({
          notices: [
            ...s.notices.slice(-2),
            { id, kind: 'memory', dir: 'up', label: ev.label, detail: ev.detail }
          ]
        }))
        setTimeout(() => get().dropNotice(id), 5200)
        break
      }
      case 'question':
        set({ question: ev.question })
        break
      case 'briefing':
        set({ briefing: ev.briefing, briefingFeed: 'loading' })
        break
      case 'briefing-feed':
        set({ briefingFeed: ev.feed ?? 'none' })
        break
      case 'chapter':
        set({ chapter: { title: ev.title, place: ev.place, at: ev.at } })
        setTimeout(() => {
          if (get().chapter?.at === ev.at) set({ chapter: null })
        }, 5200)
        break
      case 'shutdown':
        set({ shuttingDown: true })
        break
    }
  }
}))

/** Any page is running a turn. */
export function anyBusy(s: Pick<State, 'busy' | 'stash'>): boolean {
  return s.busy || Object.values(s.stash).some((l) => l.busy)
}

/** Switch pages: show it now and tell main (which starts a restored page's CLI). */
export function switchTab(id: string): void {
  useStore.getState().showTab(id)
  // Pages may run on different backends (Claude, Gemini, local): refresh the model list.
  void window.api
    .tabsActivate(id)
    .then(() => window.api.getCapabilities())
    .then((c) => {
      if (c && useStore.getState().activeTab === id)
        useStore.getState().applyClaude({ t: 'capabilities', ...c }, id)
    })
    .catch(() => undefined)
}

export function avatarStatus(
  s: Pick<
    State,
    | 'permissions'
    | 'busy'
    | 'speaking'
    | 'errorFlashUntil'
    | 'listening'
    | 'stash'
    | 'talk'
    | 'wake'
  >
): AvatarStatus {
  if (s.permissions.length) return 'alert'
  if (s.listening !== 'off' || s.talk === 'capturing' || s.wake === 'recording') return 'listening'
  if (s.errorFlashUntil > Date.now()) return 'error'
  if (anyBusy(s)) return 'working'
  if (s.speaking) return 'talking'
  // Talk mode on: the LED shows she is listening while nothing else is going on.
  if (s.talk !== 'off') return 'listening'
  return 'idle'
}

/** Show a session: its page if open, else a new page. */
export async function openSession(appSessionId: string): Promise<void> {
  const page = await window.api.openAppSession(appSessionId)
  useStore.getState().showTab(page)
}

/**
 * Rewind the active page's session to just before a user message. A conversation rewind cuts the log
 * there and puts the message back into the input box, like Claude Code's /rewind.
 */
export async function rewindTo(itemId: string, what: RewindTarget): Promise<RewindResult> {
  const s = useStore.getState()
  const tab = s.activeTab
  const log = logOf(s, tab)
  const idx = log.items.findIndex((i) => i.id === itemId)
  const item = log.items[idx]
  if (!item || item.kind !== 'user' || !item.uuid) throw new Error('Nothing to rewind to')
  const res = await window.api.rewind({
    uuid: item.uuid,
    prevUuid: item.prevUuid,
    what,
    text: item.text
  })
  if (what !== 'code') {
    const cut: Partial<LogState> = { items: log.items.slice(0, idx), objective: null, todos: [] }
    const cur = useStore.getState()
    if (cur.activeTab === tab) useStore.setState(cut)
    else
      useStore.setState({
        stash: { ...cur.stash, [tab]: { ...(cur.stash[tab] ?? EMPTY_LOG), ...cut } }
      })
    cur.setDraft(item.text)
  }
  const parts = [
    what !== 'conversation' && (res.files.length ? `${res.files.length} files restored` : null),
    what !== 'code' && 'conversation forked'
  ].filter(Boolean)
  s.pushToast({ label: 'REWOUND', detail: parts.join(' · ') || 'nothing to restore', tone: 'ok' })
  return res
}

// Debug handle for devtools and the test driver (like window.__viewer)
Object.assign(window, { __store: useStore })
