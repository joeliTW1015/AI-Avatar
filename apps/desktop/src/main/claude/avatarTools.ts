import { createSdkMcpServer, tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { SCENES, isSceneId, sceneName, type SceneId, type SplatScene } from '../../shared/scenes'
import type { MusicState } from '../../shared/types'
import { folderName, type MusicService } from '../music'
import { GUIDE, GUIDE_TOPICS } from '../../shared/appGuide'
import {
  PANEL_IDS,
  PANELS,
  SETTING_DEFS,
  SETTING_LIST,
  resolvePage,
  type UiAction
} from '../../shared/appControl'
import {
  findSettingsPage,
  ALL_PAGES,
  isSettingsPage,
  type SettingsPage
} from '../../shared/settingsPages'
import type { TabsState } from '../../shared/types'
import type { TimerService } from '../timers'
import type { TodoService } from '../todos'
import { seeScreenTool } from './screenTool'

/** The app's own MCP server and its tools, as Claude Code names them */
export const AVATAR_MCP = 'avatar'
const name = (t: string): string => `mcp__${AVATAR_MCP}__${t}`
export const SCREEN_TOOL = name('see_screen')
/** Music, the stage background, the to-do list and reminders: the user gave her these, so they never ask */
export const AVATAR_AUTO_TOOLS = [
  'music_library',
  'music_search',
  'music_play',
  'music_control',
  'set_scene',
  'todo_list',
  'todo_add',
  'todo_done',
  'todo_rename',
  'timer_list',
  'timer_set',
  'timer_cancel',
  'app_open',
  'app_page',
  'app_mode',
  'app_setting',
  'app_status',
  'app_help',
  'remember'
].map(name)

interface Deps {
  music: MusicService
  setScene: (id: SceneId) => Promise<void>
  scene: () => SceneId
  /** The 3D scans (splat scenes) there are now */
  splats: () => SplatScene[]
  /** The user's own to-do list and reminders */
  todos: TodoService
  timers: TimerService
  /** The interface and the app's own state, for the app_* tools */
  control: {
    ui: (a: UiAction) => void
    tabs: () => TabsState
    applySetting: (patch: Record<string, unknown>) => void
    status: (what: string) => Promise<string>
  }
  /** Keep a fact long-term; the stored fact, or null when it was already known (or memory off) */
  remember: (fact: string) => string | null
}

let deps: Deps | null = null

/** Give the tools what they act on (main, once at startup). */
export function provideAvatarTools(d: Deps): void {
  deps = d
}

const need = (): Deps => {
  if (!deps) throw new Error('The app is still starting')
  return deps
}

const text = (t: string): { content: { type: 'text'; text: string }[] } => ({
  content: [{ type: 'text', text: t }]
})

const fail = (err: unknown): { content: { type: 'text'; text: string }[]; isError: true } => ({
  content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
  isError: true
})

const describe = (s: MusicState): string =>
  s.track
    ? `${s.playing ? 'Playing' : 'Paused'}: "${s.track.title}"${s.track.folder || s.track.category ? ` (${s.track.folder ? s.track.folder.split('/').map(folderName).join(' / ') : s.track.category})` : ''} — ${s.mode}, track ${s.index + 1} of ${s.length} in ${s.scope}.`
    : 'Nothing is playing.'

const SCENE_LIST = SCENES.map((s) => `${s.id} (${s.name}; ${s.zh})`).join(', ')

/** Built-in scenes, and the 3D scans there were when the session started */
const sceneList = (): string => {
  const splats = deps?.splats() ?? []
  const scans = splats.map((s) => `${s.id} (${s.name}${s.zh ? `; ${s.zh}` : ''})`).join(', ')
  return scans
    ? `${SCENE_LIST}. 3D scans (real depth; 3D 掃描場景): ${scans}`
    : `${SCENE_LIST}. The user may add 3D scans (ids "splat:<name>") in Settings › Background`
}

/**
 * The app's in-process MCP server, on every session: `see_screen`, plus the music player and
 * the stage background, which the user lets her run without asking. A fresh server per session
 * start (an MCP server instance serves one connection).
 */
export function avatarMcpServer(opts: {
  /** Her long-term memory (chat, where she is the one talking) */
  remember: boolean
}): ReturnType<typeof createSdkMcpServer> {
  return createSdkMcpServer({ name: AVATAR_MCP, version: '1.0.0', tools: avatarToolDefs(opts) })
}

/**
 * Her tools as plain definitions (name, description, zod shape, handler), shared by the Claude
 * MCP server above and the API chat sessions (Gemini / local), which call the handlers directly.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SDK types its tool list the same way
export function avatarToolDefs(opts: { remember: boolean }): SdkMcpToolDefinition<any>[] {
  return [
    ...(opts.remember ? [rememberTool()] : []),
    seeScreenTool(),
    ...listTools(),
    ...controlTools(),
    tool(
      'music_library',
      "List the user's music library as a folder tree (categories, then artists / albums, with track counts; the titles of small folders) and what is playing now.",
      {},
      async () => {
        try {
          const { music } = need()
          const lib = music.library()
          const lines = lib.folders.map((f) => {
            const pad = '  '.repeat(f.depth)
            const own = lib.tracks.filter((t) => t.id.slice(0, t.id.lastIndexOf('/')) === f.path)
            const titles =
              own.length && own.length <= 12 ? `: ${own.map((t) => t.title).join(' | ')}` : ''
            return `${pad}${f.name} (${f.count}) — folder: ${f.path}${titles}`
          })
          const loose = lib.tracks.filter((t) => !t.category)
          if (loose.length) lines.push(`(library root): ${loose.map((t) => t.title).join(' | ')}`)
          return text(
            `${describe(music.state())}\nLibrary ${lib.folder}: ${lib.tracks.length} tracks.\n${lines.join('\n') || 'The library is empty.'}\nBig folders list no titles: use music_search, or music_play with folder.`
          )
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'music_search',
      'Fuzzy-search the music library by title, artist / album folder or category. Names are usually English: turn what the user asked for into likely English words first (鋼琴 → piano, 輕鬆 → chill, 有活力 → upbeat, 蕭邦 → Chopin, 夜曲 → Nocturne, 前奏曲 → Prelude, 馬勒 → Mahler, 拉赫曼尼諾夫 → Rachmaninov, 第二號 → No. 2). Typos and partial words are fine.',
      {
        query: z.string().describe('Words from the title or category'),
        limit: z.number().int().min(1).max(20).optional()
      },
      async ({ query, limit }) => {
        try {
          const hits = need().music.search(query, limit ?? 5)
          if (!hits.length)
            return text(`Nothing matches "${query}". Try music_library to see what there is.`)
          return text(
            hits
              .map(
                (h) =>
                  `${h.title} — ${[h.category, h.folder.split('/').map(folderName).join(' / ')].filter(Boolean).join(' / ') || 'library root'} — id: ${h.id} (match ${h.score.toFixed(2)})`
              )
              .join('\n')
          )
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'music_play',
      'Play music: a track by id (from music_search; then the rest of its album follows), a whole folder (an artist or album, in album order: "play Chopin\'s Nocturnes" → folder from music_library), the best match for a query, or a whole category. With no arguments it resumes, or plays the whole library. mode: order (in sequence) or shuffle.',
      {
        track: z.string().optional().describe('Track id from music_search'),
        folder: z
          .string()
          .optional()
          .describe('Folder path from music_library (an artist or an album)'),
        query: z.string().optional().describe('Title, artist, album or category words (English)'),
        category: z.string().optional(),
        mode: z.enum(['order', 'shuffle']).optional()
      },
      async (args) => {
        try {
          return text(describe(need().music.play(args)))
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'music_control',
      'Control the music player: pause, resume, replay (the current track from the start), next, previous, stop; or change the mode to order / shuffle.',
      {
        action: z.enum(['pause', 'resume', 'replay', 'next', 'previous', 'stop', 'status']),
        mode: z.enum(['order', 'shuffle']).optional()
      },
      async ({ action, mode }) => {
        try {
          const { music } = need()
          let s = mode ? music.setMode(mode) : music.state()
          if (action !== 'status') s = music.control(action)
          return text(describe(s))
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'set_scene',
      `Change the background behind you (the stage) when the user asks; it changes with a short transition. Scenes: ${sceneList()}.`,
      { scene: z.string() },
      async ({ scene }) => {
        try {
          const d = need()
          if (!isSceneId(scene)) throw new Error(`Unknown scene: ${scene}`)
          const before = d.scene()
          await d.setScene(scene)
          const name = sceneName(scene, d.splats())
          return text(
            before === scene ? `The scene is already ${name}.` : `The scene is now ${name}.`
          )
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    )
  ]
}

/** Her own long-term memory: she decides what is worth keeping (the app shows an unlock). */
function rememberTool(): SdkMcpToolDefinition<{ fact: z.ZodString }> {
  return tool(
    'remember',
    'Keep one important, lasting thing about the user in your long-term memory: their name or how to address them, a preference, a habit, a goal or project, someone or something they care about, an important date or event. One fact per call (call it again for another), one short English sentence under 120 characters (e.g. "The user\'s cat is called Mochi."). Only for things worth remembering for weeks, never small talk, the task at hand or what you already remember.',
    { fact: z.string().min(6).max(160) },
    async ({ fact }) => {
      try {
        const kept = need().remember(fact)
        return text(kept ? 'Remembered.' : 'You already remember that (or memory is off).')
      } catch (err) {
        return fail(err)
      }
    },
    { alwaysLoad: true }
  )
}

const clockTime = (ms: number): string =>
  new Date(ms).toLocaleString('en-US', {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    ...(ms - Date.now() > 20 * 3_600_000 ? { month: 'short', day: 'numeric' } : {})
  })

/** "15:30" / "3:30 pm" → the next time the clock shows it (epoch ms), or null */
function nextClock(spec: string): number | null {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s*$/i.exec(spec)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2] ?? 0)
  if (m[3]) {
    if (h < 1 || h > 12) return null
    h = (h % 12) + (m[3][0].toLowerCase() === 'p' ? 12 : 0)
  }
  if (h > 23 || min > 59) return null
  const d = new Date()
  d.setHours(h, min, 0, 0)
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/** The user's to-do list and reminders: she adds and ticks items, sets and cancels timers. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SDK types its tool list the same way
function listTools(): SdkMcpToolDefinition<any>[] {
  const todoLine = (t: { id: string; text: string; doneAt?: number }): string =>
    `[${t.id}] ${t.doneAt ? '(done) ' : ''}${t.text}`
  const tools = [
    tool(
      'todo_list',
      "List the user's own to-do list (not your task list): every item with its id, in the user's order, finished ones marked (done).",
      {},
      async () => {
        try {
          const list = need().todos.list()
          return text(list.length ? list.map(todoLine).join('\n') : 'The to-do list is empty.')
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'todo_add',
      'Add one item to the user\'s to-do list when they ask you to ("add … to my to-do list", "remind me to … sometime" without a time). One short task per call, in the user\'s own words and language, under 200 characters. Skip it if the list already has the same item.',
      { text: z.string().min(1).max(200) },
      async ({ text: task }) => {
        try {
          const item = need().todos.add(task, true)
          return text(`Added: ${todoLine(item)}`)
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'todo_done',
      "Tick an item off the user's to-do list (or untick it with done: false). Get the id from todo_list.",
      { id: z.string(), done: z.boolean().optional().describe('default true') },
      async ({ id, done }) => {
        try {
          const { todos } = need()
          const cur = todos.list().find((t) => t.id === id)
          if (!cur) return fail(`No item with id ${id}. Use todo_list.`)
          if (!!cur.doneAt === (done ?? true))
            return text(`Already ${cur.doneAt ? 'done' : 'open'}.`)
          todos.toggle(id, true)
          return text(`${done === false ? 'Reopened' : 'Done'}: ${cur.text}`)
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'todo_rename',
      "Reword an item on the user's to-do list. Get the id from todo_list.",
      { id: z.string(), text: z.string().min(1).max(200) },
      async ({ id, text: task }) => {
        try {
          const { todos } = need()
          if (!todos.list().some((t) => t.id === id))
            return fail(`No item with id ${id}. Use todo_list.`)
          todos.rename(id, task)
          return text('Renamed.')
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'timer_list',
      "List the user's reminders (timers) that have not rung yet, with ids and when they ring.",
      {},
      async () => {
        try {
          const list = need().timers.list()
          return text(
            list.length
              ? list.map((t) => `[${t.id}] ${t.label} — ${clockTime(t.at)}`).join('\n')
              : 'No reminders are set.'
          )
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'timer_set',
      'Set a reminder: at the time it rings, the app plays the alarm and you tell the user it is time for `label`. Give either `minutes` from now (up to 10080) or `at`, a clock time ("15:30" or "3:30 pm", the next time the clock shows it, so tomorrow if it has passed). label: short, in the user\'s own words.',
      {
        label: z.string().min(1).max(80),
        minutes: z.number().min(0.1).max(10080).optional(),
        at: z.string().optional().describe('Clock time, e.g. "15:30" or "3:30 pm"')
      },
      async ({ label, minutes, at }) => {
        try {
          if ((minutes === undefined) === (at === undefined))
            return fail('Give exactly one of minutes or at.')
          const when = at !== undefined ? nextClock(at) : undefined
          if (at !== undefined && when === null) return fail(`Cannot read the time "${at}".`)
          const t = need().timers.add({ label, ...(when ? { at: when } : { minutes }) })
          return text(`Reminder set: ${t.label} — rings ${clockTime(t.at)}. [${t.id}]`)
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'timer_cancel',
      'Cancel a reminder that has not rung yet. Get the id from timer_list.',
      { id: z.string() },
      async ({ id }) => {
        try {
          const { timers } = need()
          if (!timers.list().some((t) => t.id === id)) return fail(`No reminder with id ${id}.`)
          timers.cancel(id)
          return text('Reminder cancelled.')
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    )
  ]
  return tools
}

/** The interface: panels, pages, modes and a few settings, plus what the app knows about itself. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SDK types its tool list the same way
function controlTools(): SdkMcpToolDefinition<any>[] {
  const tools = [
    tool(
      'app_open',
      `Open or close a panel of the app when the user asks: ${PANEL_IDS.map((p) => `${p} (${PANELS[p].zh})`).join(', ')}. For settings you can also open one page: pass \`page\` as a page id or a few words describing it (alarm, subtitles, volume…). Settings pages: ${ALL_PAGES.map((p) => p.id).join(', ')}.`,
      {
        panel: z.enum(PANEL_IDS as [string, ...string[]]),
        open: z.boolean().optional().describe('default true; false closes it'),
        page: z.string().optional().describe('settings only')
      },
      async ({ panel, open, page }) => {
        try {
          const id = panel as (typeof PANEL_IDS)[number]
          let target: SettingsPage | undefined
          if (page) {
            target = isSettingsPage(page) ? page : (findSettingsPage(page) ?? undefined)
            if (!target)
              return fail(
                `No settings page matches "${page}". Pages: ${ALL_PAGES.map((p) => p.id).join(', ')}.`
              )
          }
          need().control.ui({ t: 'panel', panel: id, open: open ?? true, page: target })
          const where = target ? ` → ${ALL_PAGES.find((p) => p.id === target)!.label}` : ''
          return text(`${open === false ? 'Closed' : 'Opened'} ${PANELS[id].name}${where}.`)
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'app_page',
      'Switch to another page (conversation): `to` is "next", "previous", a number (1-based) or part of its name; "new" opens the new-page dialog. The open pages are listed by app_status pages.',
      { to: z.string() },
      async ({ to }) => {
        try {
          const { control } = need()
          if (to.trim().toLowerCase() === 'new') {
            control.ui({ t: 'panel', panel: 'newpage', open: true })
            return text('Opened the new-page dialog.')
          }
          const { tabs, activeId } = control.tabs()
          const id = resolvePage(tabs, activeId, to)
          if (!id)
            return fail(
              `No page matches "${to}". Open pages: ${tabs.map((t, i) => `${i + 1}. ${t.name}`).join('; ') || 'none'}.`
            )
          control.ui({ t: 'page', id })
          return text(`Switched to ${tabs.find((t) => t.id === id)!.name}.`)
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'app_mode',
      'Switch an app mode: pet (the small desktop-pet window), talk (continuous voice conversation), or stop (interrupt what the current page is doing). `on` defaults to true; ignored for stop.',
      { what: z.enum(['pet', 'talk', 'stop']), on: z.boolean().optional() },
      async ({ what, on }) => {
        try {
          const { control } = need()
          const v = on ?? true
          if (what === 'pet') control.ui({ t: 'pet', open: v })
          else if (what === 'talk') control.ui({ t: 'talk', on: v })
          else control.ui({ t: 'interrupt' })
          return text(
            what === 'stop' ? 'Stopped the current page.' : `${what} mode ${v ? 'on' : 'off'}.`
          )
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'app_setting',
      `Change one app setting when the user asks. Keys:\n${SETTING_LIST}\nOnly these; anything else the user changes in Settings themselves.`,
      {
        key: z.enum(Object.keys(SETTING_DEFS) as [string, ...string[]]),
        value: z.union([z.string(), z.number(), z.boolean()])
      },
      async ({ key, value }) => {
        try {
          const made = SETTING_DEFS[key].make(value)
          if (typeof made === 'string') return fail(made)
          need().control.applySetting(made)
          return text(`${key} is now ${value}.`)
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'app_status',
      "What the app knows right now: usage (plan 5-hour / weekly use and today's cost), git (the active work page's repository), pages (open conversations), reminders, todos, or all.",
      { what: z.enum(['usage', 'git', 'pages', 'reminders', 'todos', 'all']).optional() },
      async ({ what }) => {
        try {
          return text(await need().control.status(what ?? 'all'))
        } catch (err) {
          return fail(err)
        }
      },
      { alwaysLoad: true }
    ),
    tool(
      'app_help',
      `How the app works, for when the user asks how to do something or what a feature is. Topics: ${GUIDE_TOPICS.join(', ')}. Without a topic it lists them.`,
      { topic: z.string().optional() },
      async ({ topic }) => {
        const t = (topic ?? '').trim().toLowerCase()
        if (!t) return text(`Topics: ${GUIDE_TOPICS.join(', ')}.`)
        const key =
          GUIDE_TOPICS.find((k) => k === t) ??
          GUIDE_TOPICS.find((k) => k.includes(t) || t.includes(k))
        return key
          ? text(GUIDE[key])
          : fail(`No topic "${topic}". Topics: ${GUIDE_TOPICS.join(', ')}.`)
      },
      { alwaysLoad: true }
    )
  ]
  return tools
}
