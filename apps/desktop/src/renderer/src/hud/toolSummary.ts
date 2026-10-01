/** One-line description of a tool call for cards and the permission dial. */
export function toolSummary(name: string, input: Record<string, unknown>): string {
  const s = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '')
  switch (name) {
    case 'Bash':
      return s('command')
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return s('file_path')
    case 'NotebookEdit':
      return s('notebook_path')
    case 'Grep':
      return `${s('pattern')}${s('path') ? `  in ${s('path')}` : ''}`
    case 'Glob':
      return s('pattern')
    case 'WebFetch':
      return s('url')
    case 'WebSearch':
      return s('query')
    case 'Task':
    case 'Agent':
      return s('description')
    case 'TodoWrite':
      return Array.isArray(input.todos) ? `${input.todos.length} todos` : ''
    case 'ExitPlanMode':
      return 'Plan ready for review'
    default: {
      const first = Object.values(input).find((v) => typeof v === 'string')
      return typeof first === 'string' ? first : ''
    }
  }
}

/** A tool's name as the UI shows it: MCP tools without the mcp__server__ prefix. */
export function toolLabel(name: string): string {
  if (name === 'mcp__avatar__see_screen') return 'See screen'
  const m = /^mcp__(.+?)__(.+)$/.exec(name)
  return m ? `${m[1]} · ${m[2]}` : name
}
