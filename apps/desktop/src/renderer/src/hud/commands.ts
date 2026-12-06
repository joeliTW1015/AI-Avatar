import type { CommandInfo, SessionMode, WorkEngine } from '../../../shared/types'
import { activePage, logOf, useStore } from '../store/store'
import { errText } from './tabs'

/** Default quick-command buttons per coding agent (filtered to commands the agent actually offers). */
export const DEFAULT_PINS: Record<WorkEngine, string[]> = {
  claude: ['compact', 'clear', 'review'],
  agy: ['compact', 'clear', 'plan', 'goal'],
  opencode: ['compact', 'clear', 'init', 'review'],
  omp: ['compact', 'clear']
}

/** Commands that wrap a user prompt (clicking the button inserts "/cmd " instead of sending empty). */
const PROMPT_COMMANDS = new Set(['plan', 'goal', 'schedule', 'browser', 'teamwork', 'boost'])

/** True when a command expects text after "/name " before sending. */
export function needsInputAfter(c: CommandInfo): boolean {
  if (PROMPT_COMMANDS.has(c.name)) return true
  const hint = c.argumentHint.trim()
  return !!hint && !hint.startsWith('[') && !/optional/i.test(hint)
}

/** Commands matching the text after "/", pinned first, then prefix matches. */
export function filterCommands(
  commands: CommandInfo[],
  query: string,
  pinned: string[]
): CommandInfo[] {
  const q = query.toLowerCase()
  const score = (c: CommandInfo): number =>
    (pinned.includes(c.name) ? 0 : 2) + (c.name.toLowerCase().startsWith(q) ? 0 : 1)
  return commands
    .filter(
      (c) => !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q)
    )
    .sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name))
}

/** Commands the app handles itself instead of sending them to the coding agent. */
export const LOCAL_COMMANDS: CommandInfo[] = [
  {
    name: 'clear',
    description: 'Clear this page and start a new conversation',
    argumentHint: ''
  },
  {
    name: 'rewind',
    description: 'Go back to before your last message (code and/or conversation)',
    argumentHint: ''
  },
  {
    name: 'pet',
    description: 'Pet mode: shrink to a small window with just the avatar',
    argumentHint: ''
  }
]

/** App-local commands available on this page (rewind: Claude work only; clear: non-Claude backends). */
export function localCommandsFor(
  mode: SessionMode,
  backend: 'claude' | 'api' | 'acp' | undefined
): CommandInfo[] {
  return LOCAL_COMMANDS.filter((c) => {
    if (c.name === 'rewind') return mode === 'work' && backend === 'claude'
    // Claude Code runs /clear natively inside its SDK session; other backends reset in-place here.
    if (c.name === 'clear') return backend !== undefined && backend !== 'claude'
    return true
  })
}

/** Run an app-local command; false when the text isn't one. */
export function runLocalCommand(text: string): boolean {
  const name = /^\/(\S+)\s*$/.exec(text)?.[1]
  if (!name) return false
  const st = useStore.getState()
  const page = activePage(st)
  const local = localCommandsFor(page?.mode ?? 'work', page?.backend)
  if (!local.some((c) => c.name === name)) return false
  if (name === 'pet') {
    void window.api.togglePet(true)
  } else if (name === 'clear') {
    if (st.busy) {
      st.pushToast({ label: 'CLEAR', detail: 'Wait for this turn to finish', tone: 'warn' })
    } else if (!page) {
      st.pushToast({ label: 'CLEAR', detail: 'No page is open', tone: 'info' })
    } else {
      void window.api
        .clearPage(page.id)
        .then(() =>
          useStore.getState().pushToast({
            label: 'CLEARED',
            detail: 'Started a fresh conversation',
            tone: 'info'
          })
        )
        .catch((err) =>
          useStore.getState().pushToast({ label: 'CLEAR', detail: errText(err), tone: 'warn' })
        )
    }
  } else if (name === 'rewind') {
    const items = logOf(st, st.activeTab).items
    const last = items.findLast((i) => i.kind === 'user' && !!i.uuid)
    if (page?.mode !== 'work') {
      st.pushToast({ label: 'REWIND', detail: 'Only work pages can be rewound', tone: 'warn' })
    } else if (st.busy) {
      st.pushToast({ label: 'REWIND', detail: 'Wait for this turn to finish', tone: 'warn' })
    } else if (!last) {
      st.pushToast({ label: 'REWIND', detail: 'Nothing to rewind yet', tone: 'info' })
    } else {
      st.setRewindItem(last.id)
    }
  }
  return true
}
