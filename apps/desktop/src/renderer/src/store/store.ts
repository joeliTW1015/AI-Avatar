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
  TodoItem
} from '../../../shared/types'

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
}

/** LED semantics: blue idle, amber processing, red needs attention. */
export type AvatarStatus = 'idle' | 'working' | 'talking' | 'alert' | 'error' | 'listening'

interface State {
  items: LogItem[]
  busy: boolean
  sessionId: string | null
  model: string | null
  cwd: string
  mode: PermissionMode
  costUsd: number
  context: { used: number; max: number } | null
  objective: string | null
  todos: TodoItem[]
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
  /** Microphone state for dictation */
  listening: 'off' | 'recording' | 'transcribing'
  limits: { fiveHour: LimitWindow | null; week: LimitWindow | null }
  models: ModelOption[]
  commands: CommandInfo[]
  /** Bumped when the active character is reloaded, so the stage reloads its model */
  characterRev: number

  applyClaude(ev: ClaudeEvent): void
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

export const useStore = create<State>((set, get) => ({
  items: [],
  busy: false,
  sessionId: null,
  model: null,
  cwd: '',
  mode: 'default',
  costUsd: 0,
  context: null,
  objective: null,
  todos: [],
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
  reset: () =>
    set({
      items: [],
      sessionId: null,
      costUsd: 0,
      context: null,
      objective: null,
      todos: [],
      permissions: []
    }),

  applyClaude: (ev) => {
    const s = get()
    switch (ev.t) {
      case 'limits':
        set({ limits: { fiveHour: ev.fiveHour, week: ev.week } })
        break
      case 'capabilities':
        set({ models: ev.models, commands: ev.commands })
        break
      case 'history': {
        // Rebuild the log from a resumed transcript without toasts or error flashes.
        s.reset()
        set({ sessionId: ev.sessionId, cwd: ev.cwd })
        replaying = true
        try {
          for (const e of ev.events) get().applyClaude(e)
        } finally {
          replaying = false
        }
        set({ objective: null })
        break
      }
      case 'init':
        set({ sessionId: ev.sessionId, model: ev.model, cwd: ev.cwd })
        break
      case 'busy':
        set({ busy: ev.busy })
        break
      case 'user':
        set({
          items: [
            ...s.items,
            { kind: 'user', id: nextId(), text: ev.text, attachments: ev.attachments }
          ],
          objective: s.todos.find((t) => t.status === 'in_progress')?.activeForm ?? ev.text
        })
        break
      case 'text-delta': {
        const idx = s.items.findIndex((i) => i.kind === 'text' && i.id === ev.blockKey)
        if (idx === -1) {
          set({
            items: [...s.items, { kind: 'text', id: ev.blockKey, text: ev.text, streaming: true }]
          })
        } else {
          const items = s.items.slice()
          const it = items[idx] as Extract<LogItem, { kind: 'text' }>
          items[idx] = { ...it, text: it.text + ev.text }
          set({ items })
        }
        break
      }
      case 'text': {
        const idx = s.items.findIndex((i) => i.kind === 'text' && i.id === ev.blockKey)
        const item: LogItem = { kind: 'text', id: ev.blockKey, text: ev.text, streaming: false }
        if (idx === -1) set({ items: [...s.items, item] })
        else {
          const items = s.items.slice()
          items[idx] = item
          set({ items })
        }
        break
      }
      case 'tool-use':
        set({
          items: [
            ...s.items,
            { kind: 'tool', id: ev.id, name: ev.name, input: ev.input, parentId: ev.parentId }
          ]
        })
        break
      case 'tool-result': {
        const items = s.items.map((i) =>
          i.kind === 'tool' && i.id === ev.toolUseId
            ? { ...i, result: ev.content, isError: ev.isError }
            : i
        )
        set({ items })
        const tool = items.find((i) => i.kind === 'tool' && i.id === ev.toolUseId) as
          Extract<LogItem, { kind: 'tool' }> | undefined
        if (tool && !ev.isError && FILE_TOOLS.has(tool.name)) {
          s.pushToast({
            label: 'FILE UPDATED',
            detail: basename(tool.input.file_path ?? tool.input.notebook_path),
            tone: 'info'
          })
        }
        break
      }
      case 'todos': {
        const active = ev.todos.find((t) => t.status === 'in_progress')
        const done = ev.todos.filter((t) => t.status === 'completed').length
        set({ todos: ev.todos, objective: active?.activeForm ?? active?.content ?? s.objective })
        s.pushToast({
          label: 'OBJECTIVE UPDATED',
          detail: `${done} / ${ev.todos.length} 完成`,
          tone: 'info'
        })
        break
      }
      case 'permission-request':
        set({ permissions: [...s.permissions, ev] })
        break
      case 'permission-resolved':
        set({ permissions: s.permissions.filter((p) => p.reqId !== ev.reqId) })
        break
      case 'result':
        set({
          costUsd: ev.costUsd,
          items: [
            // Tool calls cut off by an interrupt or failure never get a result; close them out.
            ...s.items.map((i) =>
              i.kind === 'tool' && i.result === undefined
                ? { ...i, result: '（未完成）', isError: !ev.interrupted }
                : i
            ),
            {
              kind: 'result',
              id: nextId(),
              ok: !ev.isError,
              interrupted: ev.interrupted,
              costUsd: ev.costUsd,
              durationMs: ev.durationMs,
              subtype: ev.subtype
            }
          ],
          ...(ev.isError ? { errorFlashUntil: Date.now() + 4000 } : {})
        })
        if (ev.interrupted) s.pushToast({ label: 'TASK INTERRUPTED', tone: 'warn' })
        else if (ev.isError)
          s.pushToast({ label: 'TASK FAILED', detail: ev.subtype, tone: 'alert' })
        else
          s.pushToast({
            label: 'TASK COMPLETE',
            detail: `${(ev.durationMs / 1000).toFixed(1)} 秒`,
            tone: 'ok'
          })
        break
      case 'context': {
        const prev = s.context
        set({ context: { used: ev.used, max: ev.max } })
        const pct = ev.used / ev.max
        if (pct > 0.8 && (!prev || prev.used / prev.max <= 0.8)) {
          s.pushToast({
            label: 'CONTEXT CRITICAL',
            detail: `已使用 ${Math.round(pct * 100)}%`,
            tone: 'warn'
          })
        }
        break
      }
      case 'error':
        set({
          items: [...s.items, { kind: 'error', id: nextId(), message: ev.message }],
          errorFlashUntil: Date.now() + 4000
        })
        s.pushToast({ label: 'SYSTEM ERROR', detail: ev.message.slice(0, 80), tone: 'alert' })
        break
    }
  },

  applyAvatar: (ev) => {
    switch (ev.t) {
      case 'say':
        set({
          speech: {
            id: ev.id,
            speech: ev.speech,
            subtitle: ev.subtitle,
            emotion: ev.emotion,
            motion: ev.motion,
            audio: ev.audio
          },
          emotion: ev.emotion
        })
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

export function avatarStatus(
  s: Pick<State, 'permissions' | 'busy' | 'speaking' | 'errorFlashUntil' | 'listening'>
): AvatarStatus {
  if (s.permissions.length) return 'alert'
  if (s.listening !== 'off') return 'listening'
  if (s.errorFlashUntil > Date.now()) return 'error'
  if (s.busy) return 'working'
  if (s.speaking) return 'talking'
  return 'idle'
}

/** Start a fresh Claude session in the given folder, clearing the log. */
export async function restartSession(cwd: string): Promise<void> {
  useStore.getState().reset()
  useStore.getState().setCwd(cwd)
  await window.api.startSession({ cwd })
}
