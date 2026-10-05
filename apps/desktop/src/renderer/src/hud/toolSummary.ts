import { questionsOf } from './askInput'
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
    case 'AskUserQuestion':
      return questionsOf(input)[0]?.question ?? 'Claude has a question'
    default: {
      const first = Object.values(input).find((v) => typeof v === 'string')
      return typeof first === 'string' ? first : ''
    }
  }
}

/** The app's own tools (avatar MCP server) */
const AVATAR_LABELS: Record<string, string> = {
  see_screen: 'See screen',
  music_library: 'Music library',
  music_search: 'Music search',
  music_play: 'Play music',
  music_control: 'Music',
  set_scene: 'Scene',
  todo_list: 'To-do list',
  todo_add: 'Add to-do',
  todo_done: 'Tick to-do',
  todo_rename: 'Rename to-do',
  timer_list: 'Reminders',
  timer_set: 'Set reminder',
  timer_cancel: 'Cancel reminder',
  app_open: 'Open panel',
  app_page: 'Switch page',
  app_mode: 'App mode',
  app_setting: 'Change setting',
  app_status: 'App status',
  app_help: 'App help'
}

/** A tool's name as the UI shows it: MCP tools without the mcp__server__ prefix. */
export function toolLabel(name: string): string {
  const own = AVATAR_LABELS[name.replace(/^mcp__avatar__/, '')]
  if (name.startsWith('mcp__avatar__') && own) return own
  const m = /^mcp__(.+?)__(.+)$/.exec(name)
  return m ? `${m[1]} · ${m[2]}` : name
}
