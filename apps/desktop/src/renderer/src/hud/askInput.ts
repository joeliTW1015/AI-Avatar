import type { AskQuestion } from '../../../shared/types'

/** Claude's AskUserQuestion input, tolerant of missing fields. */
export function questionsOf(input: Record<string, unknown>): AskQuestion[] {
  if (!Array.isArray(input.questions)) return []
  return input.questions
    .filter((q): q is Record<string, unknown> => !!q && typeof q === 'object')
    .map((q) => ({
      question: String(q.question ?? ''),
      header: typeof q.header === 'string' ? q.header : undefined,
      multiSelect: q.multiSelect === true,
      options: Array.isArray(q.options)
        ? q.options
            .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object')
            .map((o) => ({
              label: String(o.label ?? ''),
              description: typeof o.description === 'string' ? o.description : undefined
            }))
        : []
    }))
    .filter((q) => q.question)
}
