import { createSdkMcpServer, tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { SCENES, SCENE_IDS, type SceneId } from '../../shared/scenes'
import type { MusicState } from '../../shared/types'
import { folderName, type MusicService } from '../music'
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
  'remember'
].map(name)

interface Deps {
  music: MusicService
  setScene: (id: SceneId) => void
  scene: () => SceneId
  /** The user's own to-do list and reminders */
  todos: TodoService
  timers: TimerService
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

/**
 * The app's in-process MCP server, on every session: `see_screen`, plus the music player and
 * the stage background, which the user lets her run without asking. A fresh server per session
 * start (an MCP server instance serves one connection).
 */
export function avatarMcpServer(opts: {
  /** Her long-term memory (chat, where she is the one talking) */
  remember: boolean
}): ReturnType<typeof createSdkMcpServer> {
  return createSdkMcpServer({
    name: AVATAR_MCP,
    version: '1.0.0',
    tools: [
      ...(opts.remember ? [rememberTool()] : []),
      seeScreenTool(),
      ...listTools(),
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
        `Change the background behind you (the stage) when the user asks; it changes with a short transition. Scenes: ${SCENE_LIST}.`,
        { scene: z.enum(SCENE_IDS) },
        async ({ scene }) => {
          try {
            const d = need()
            const before = d.scene()
            d.setScene(scene)
            const info = SCENES.find((s) => s.id === scene)!
            return text(
              before === scene
                ? `The scene is already ${info.name}.`
                : `The scene is now ${info.name}.`
            )
          } catch (err) {
            return fail(err)
          }
        },
        { alwaysLoad: true }
      )
    ]
  })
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
