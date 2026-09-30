import { create } from 'zustand'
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
  ServiceState,
  SessionMode,
  TodoItem
} from '../../../shared/types'
import { speechStreams } from '../stage/speechStreams'

export type LogItem =
  | { kind: 'user'; id: string; text: string; attachments?: AttachmentSummary[] }
  | { kind: 'text'; id: string; text: string; streaming: boolean }
  | {
      kind: 'tool'
      id: string
      name: string
      input: Record<string, unknown>
      parentId: string | null
      result?: string
      isError?: boolean
    }
  | {
      kind: 'result'
      id: string
      ok: boolean
      interrupted: boolean
      costUsd: number
      durationMs: number
      subtype: string
    }
  | { kind: 'error'; id: string; message: string }

export type PermissionReq = Extract<ClaudeEvent, { t: 'permission-request' }>

export interface Toast {
  id: number
  label: string
  detail?: string
  tone: 'info' | 'ok' | 'warn' | 'alert'
}

export interface Speech {
  id: string
  speech: string
  subtitle?: string
  emotion: Emotion
  motion: AvatarMotion
  audio: ArrayBuffer | null
  /** Audio arrives through speechStreams instead of `audio` */
  stream: boolean
}

/** LED semantics: blue idle, amber processing, red needs attention. */
export type AvatarStatus = 'idle' | 'working' | 'talking' | 'alert' | 'error' | 'listening'

/** One session's log and status (work and chat each have one). */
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
}

const emptyLog = (cwd = ''): LogState => ({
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
 * The visible session's log lives at the top level (components read s.items, s.busy…); the
 * other session's log waits in `stash` and keeps receiving its events.
 */
interface State extends LogState {
  view: SessionMode
  stash: Record<SessionMode, LogState>
  mode: PermissionMode
  permissions: PermissionReq[]
  toasts: Toast[]
  speech: Speech | null
  speaking: boolean
  emotion: Emotion
  errorFlashUntil: number
  tts: { ok: boolean; detail: string } | null
  settings: AppSettings | null
  settingsOpen: boolean
  sessionsOpen: boolean
  gitOpen: boolean
  extensionsOpen: boolean
  usageOpen: boolean
  services: ServiceState[]
  /** A one-shot gesture to play; `n` changes on every request so repeats replay */
  gesture: { motion: AvatarMotion; n: number } | null
  /** Microphone state for dictation */
  listening: 'off' | 'recording' | 'transcribing'
  limits: { fiveHour: LimitWindow | null; week: LimitWindow | null }
  models: ModelOption[]
  commands: CommandInfo[]
  /** Bumped when the active character is reloaded, so the stage reloads its model */
  characterRev: number

  applyClaude(ev: ClaudeEvent, src?: SessionMode): void
  /** Switch the visible session (work ↔ chat) */
  setView(v: SessionMode): void
  applyAvatar(ev: AvatarEvent): void
  setCwd(cwd: string): void
  setMode(mode: PermissionMode): void
  setSpeaking(v: boolean): void
  pushToast(t: Omit<Toast, 'id'>): void
  dropToast(id: number): void
  reset(): void
  setSettings(s: AppSettings): void
  setSettingsOpen(open: boolean): void
  setSessionsOpen(open: boolean): void
  setGitOpen(open: boolean): void
  setExtensionsOpen(open: boolean): void
  setUsageOpen(open: boolean): void
  setServices(s: ServiceState[]): void
  playGesture(m: AvatarMotion): void
  setListening(v: State['listening']): void
  bumpCharacter(): void
}

let toastSeq = 0
/** True while a resumed transcript is being replayed into the log. */
let replaying = false
let itemSeq = 0
const nextId = (): string => `i${++itemSeq}`

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

function basename(p: unknown): string {
  return typeof p === 'string' ? (p.split(/[\\/]/).pop() ?? p) : ''
}

function pickLog(s: LogState): LogState {
  const { items, busy, sessionId, model, cwd, costUsd, context, objective, todos } = s
  return { items, busy, sessionId, model, cwd, costUsd, context, objective, todos }
}

interface Effects {
  toast: (t: Omit<Toast, 'id'>) => void
  gesture: (m: AvatarMotion) => void
  flash: () => void
  /** Chat log: no task toasts (the reply itself is the feedback) */
  chat: boolean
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
      return { ...next, objective: null }
    }
    case 'init':
      return { ...log, sessionId: ev.sessionId, model: ev.model, cwd: ev.cwd }
    case 'busy':
      return { ...log, busy: ev.busy }
    case 'user':
      return {
        ...log,
        items: [
          ...log.items,
          { kind: 'user', id: nextId(), text: ev.text, attachments: ev.attachments }
        ],
        objective: fx.chat
          ? log.objective
          : (log.todos.find((t) => t.status === 'in_progress')?.activeForm ?? ev.text)
      }
    case 'text-delta': {
      const idx = log.items.findIndex((i) => i.kind === 'text' && i.id === ev.blockKey)
      if (idx === -1)
        return {
          ...log,
          items: [...log.items, { kind: 'text', id: ev.blockKey, text: ev.text, streaming: true }]
        }
      const items = log.items.slice()
      const it = items[idx] as Extract<LogItem, { kind: 'text' }>
      items[idx] = { ...it, text: it.text + ev.text }
      return { ...log, items }
    }
    case 'text': {
      const idx = log.items.findIndex((i) => i.kind === 'text' && i.id === ev.blockKey)
      const item: LogItem = { kind: 'text', id: ev.blockKey, text: ev.text, streaming: false }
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
          ? { ...i, result: ev.content, isError: ev.isError }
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
          detail: `${(ev.durationMs / 1000).toFixed(1)} s`,
          tone: 'ok'
        })
      return {
        ...log,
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
      return { ...log, context: { used: ev.used, max: ev.max } }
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
  view: 'work',
  stash: { work: emptyLog(), chat: emptyLog() },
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
  sessionsOpen: false,
  gitOpen: false,
  extensionsOpen: false,
  usageOpen: false,
  services: [],
  gesture: null,
  listening: 'off',
  limits: { fiveHour: null, week: null },
  models: [],
  commands: [],
  characterRev: 0,

  setSettings: (settings) => set({ settings }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setSessionsOpen: (sessionsOpen) => set({ sessionsOpen }),
  setGitOpen: (gitOpen) => set({ gitOpen }),
  setExtensionsOpen: (extensionsOpen) => set({ extensionsOpen }),
  setUsageOpen: (usageOpen) => set({ usageOpen }),
  setServices: (services) => set({ services }),
  playGesture: (motion) => {
    if (!replaying) set((s) => ({ gesture: { motion, n: (s.gesture?.n ?? 0) + 1 } }))
  },
  setListening: (listening) => set({ listening }),
  bumpCharacter: () => set((s) => ({ characterRev: s.characterRev + 1 })),
  setCwd: (cwd) => set({ cwd }),
  setMode: (mode) => set({ mode }),
  setSpeaking: (speaking) => set({ speaking }),
  pushToast: (t) => {
    if (replaying) return
    const id = ++toastSeq
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id }] }))
    setTimeout(() => get().dropToast(id), 4200)
  },
  dropToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  reset: () => set({ ...emptyLog(get().cwd), busy: get().busy }),
  setView: (v) => {
    const s = get()
    if (v === s.view) return
    set({ ...s.stash[v], stash: { ...s.stash, [s.view]: pickLog(s) }, view: v })
  },

  applyClaude: (ev, src = 'work') => {
    const s = get()
    switch (ev.t) {
      // Shared across sessions.
      case 'limits':
        set({ limits: { fiveHour: ev.fiveHour, week: ev.week } })
        return
      case 'capabilities':
        if (src === 'work') set({ models: ev.models, commands: ev.commands })
        return
      case 'permission-request':
        set({ permissions: [...s.permissions, ev] })
        return
      case 'permission-resolved':
        set({ permissions: s.permissions.filter((p) => p.reqId !== ev.reqId) })
        return
    }
    const fx: Effects = {
      toast: s.pushToast,
      gesture: s.playGesture,
      flash: () => set({ errorFlashUntil: Date.now() + 4000 }),
      chat: src === 'chat'
    }
    if (src === s.view) set(reduceLog(pickLog(s), ev, fx))
    else set({ stash: { ...s.stash, [src]: reduceLog(s.stash[src], ev, fx) } })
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
            stream: !!ev.stream
          },
          emotion: ev.emotion
        })
        break
      case 'say-chunk':
        speechStreams.push(ev.id, { pcm: ev.pcm, sampleRate: ev.sampleRate })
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
    }
  }
}))

/** Whether a session is busy, whichever of the two is visible. */
export function sessionBusy(s: Pick<State, 'view' | 'busy' | 'stash'>, m: SessionMode): boolean {
  return s.view === m ? s.busy : s.stash[m].busy
}

export function avatarStatus(
  s: Pick<
    State,
    'permissions' | 'busy' | 'speaking' | 'errorFlashUntil' | 'listening' | 'view' | 'stash'
  >
): AvatarStatus {
  if (s.permissions.length) return 'alert'
  if (s.listening !== 'off') return 'listening'
  if (s.errorFlashUntil > Date.now()) return 'error'
  if (sessionBusy(s, 'work') || sessionBusy(s, 'chat')) return 'working'
  if (s.speaking) return 'talking'
  return 'idle'
}

/** Switch between project work and chatting with the avatar (the chat session starts lazily). */
export function switchView(v: SessionMode): void {
  useStore.getState().setView(v)
  if (v === 'chat') void window.api.chatEnsure()
}

/** Start a fresh Claude session in the given folder, clearing the log. */
export async function restartSession(cwd: string): Promise<void> {
  useStore.getState().setView('work')
  useStore.getState().reset()
  useStore.getState().setCwd(cwd)
  await window.api.startSession({ cwd })
}
