import type { CommandInfo } from '../../../shared/types'
import { activePage, logOf, useStore } from '../store/store'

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

/** Commands the app handles itself instead of sending them to Claude Code. */
export const LOCAL_COMMANDS: CommandInfo[] = [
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

/** Run an app-local command; false when the text isn't one. */
export function runLocalCommand(text: string): boolean {
  const name = /^\/(\S+)\s*$/.exec(text)?.[1]
  if (!name || !LOCAL_COMMANDS.some((c) => c.name === name)) return false
  const st = useStore.getState()
  if (name === 'pet') {
    void window.api.togglePet(true)
  } else if (name === 'rewind') {
    const items = logOf(st, st.activeTab).items
    const last = items.findLast((i) => i.kind === 'user' && !!i.uuid)
    if (activePage(st)?.mode !== 'work') {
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
