import { diffLines } from 'diff'

export interface FileDiff {
  /** Heading for multi-part edits */
  title?: string
  before: string
  after: string
}

export type DiffRow =
  | { kind: 'ctx' | 'add' | 'del'; oldNo: number | null; newNo: number | null; text: string }
  | { kind: 'gap'; hidden: number }

const DIFF_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/**
 * The before/after text a file tool call would produce, or null when the tool doesn't change
 * files. `before` is the current file for Write (null = new file, undefined = unknown).
 */
export function diffForTool(
  name: string,
  input: Record<string, unknown>,
  before?: string | null
): FileDiff[] | null {
  if (!DIFF_TOOLS.has(name)) return null
  switch (name) {
    case 'Edit':
      return [{ before: str(input.old_string), after: str(input.new_string) }]
    case 'MultiEdit': {
      const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : []
      return edits.map((e, i) => ({
        title: `Edit ${i + 1} / ${edits.length}`,
        before: str(e.old_string),
        after: str(e.new_string)
      }))
    }
    case 'Write':
      return [{ before: before ?? '', after: str(input.content) }]
    case 'NotebookEdit':
      return [{ before: '', after: str(input.new_source) }]
  }
  return null
}

/** Unified diff rows with `context` unchanged lines around each change; the rest collapse. */
export function diffRows(before: string, after: string, context = 3): DiffRow[] {
  const all: Exclude<DiffRow, { kind: 'gap' }>[] = []
  let oldNo = 1
  let newNo = 1
  for (const part of diffLines(before, after)) {
    const lines = part.value.replace(/\n$/, '').split('\n')
    for (const text of lines) {
      if (part.added) all.push({ kind: 'add', oldNo: null, newNo: newNo++, text })
      else if (part.removed) all.push({ kind: 'del', oldNo: oldNo++, newNo: null, text })
      else all.push({ kind: 'ctx', oldNo: oldNo++, newNo: newNo++, text })
    }
  }
  const keep = all.map(() => false)
  all.forEach((r, i) => {
    if (r.kind === 'ctx') return
    for (let j = Math.max(0, i - context); j <= Math.min(all.length - 1, i + context); j++)
      keep[j] = true
  })
  const out: DiffRow[] = []
  let hidden = 0
  all.forEach((r, i) => {
    if (keep[i]) {
      if (hidden) out.push({ kind: 'gap', hidden })
      hidden = 0
      out.push(r)
    } else hidden++
  })
  if (hidden) out.push({ kind: 'gap', hidden })
  return out
}
