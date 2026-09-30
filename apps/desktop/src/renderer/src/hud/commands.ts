import type { CommandInfo } from '../../../shared/types'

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
