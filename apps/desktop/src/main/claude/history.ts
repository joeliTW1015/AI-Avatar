import { nativeImage } from 'electron'
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AttachmentSummary, ClaudeEvent, TodoItem } from '../../shared/types'

export const MAX_TOOL_RESULT_CHARS = 20_000

/** Thumbnails (data URLs) of the images in a tool result, e.g. a screenshot Claude looked at. */
export function imagesOf(content: unknown): { images?: string[] } {
  if (!Array.isArray(content)) return {}
  const images: string[] = []
  for (const c of content as { type?: string; source?: { data?: string }; data?: string }[]) {
    if (c?.type !== 'image' || images.length >= 2) continue
    const data = c.source?.data ?? c.data
    if (!data) continue
    const img = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
    if (img.isEmpty()) continue
    const { width } = img.getSize()
    const thumb = width > 360 ? img.resize({ width: 360, quality: 'good' }) : img
    images.push(`data:image/jpeg;base64,${thumb.toJPEG(70).toString('base64')}`)
  }
  return images.length ? { images } : {}
}

export function stringifyToolResult(content: unknown): string {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((c) =>
        c && typeof c === 'object' && 'text' in c
          ? String((c as { text: unknown }).text)
          : `[${(c as { type?: string })?.type ?? 'block'}]`
      )
      .join('\n')
  }
  return JSON.stringify(content)
}

type Block = { type: string; [k: string]: unknown }

/**
 * Transcript noise Claude Code stores as user turns: command echoes, reminders, caveats, and the
 * notices of finished background tasks.
 */
export function isMetaText(text: string): boolean {
  const t = text.trimStart()
  return (
    t.startsWith('<command-') ||
    t.startsWith('<local-command') ||
    t.startsWith('<system-reminder>') ||
    t.startsWith('<task-notification>') ||
    t.startsWith('Caveat: The messages below')
  )
}

/** Turn a stored transcript into the same events a live session emits, for the log panel. */
export function transcriptToEvents(messages: SessionMessage[]): ClaudeEvent[] {
  const out: ClaudeEvent[] = []
  // The chain entry before each user turn: where a conversation rewind forks from.
  let prevUuid: string | undefined
  for (const m of messages) {
    const msg = m.message as { content?: unknown } | undefined
    const content = msg?.content
    // Transcript entries carry an ISO timestamp the SDK type doesn't declare.
    const stamp = Date.parse((m as { timestamp?: string }).timestamp ?? '')
    const ids = { uuid: m.uuid, prevUuid, ...(stamp ? { at: stamp } : {}) }
    prevUuid = m.uuid
    if (m.type === 'user') {
      if (typeof content === 'string') {
        if (!isMetaText(content)) out.push({ t: 'user', text: content, ...ids })
        continue
      }
      if (!Array.isArray(content)) continue
      const texts: string[] = []
      const attachments: AttachmentSummary[] = []
      for (const b of content as Block[]) {
        if (b.type === 'tool_result') {
          out.push({
            t: 'tool-result',
            toolUseId: String(b.tool_use_id),
            content: stringifyToolResult(b.content).slice(0, MAX_TOOL_RESULT_CHARS),
            ...imagesOf(b.content),
            isError: !!b.is_error
          })
        } else if (b.type === 'text' && typeof b.text === 'string' && !isMetaText(b.text)) {
          texts.push(b.text)
        } else if (b.type === 'image') {
          attachments.push({ kind: 'image', name: 'image' })
        } else if (b.type === 'document') {
          attachments.push({ kind: 'pdf', name: 'document.pdf' })
        }
      }
      if (texts.length || attachments.length) {
        out.push({
          t: 'user',
          text: texts.join('\n'),
          attachments: attachments.length ? attachments : undefined,
          ...ids
        })
      }
    } else if (m.type === 'assistant' && Array.isArray(content)) {
      ;(content as Block[]).forEach((b, i) => {
        if (b.type === 'text' && typeof b.text === 'string' && !m.parent_tool_use_id) {
          out.push({
            t: 'text',
            blockKey: `${m.uuid}:${i}`,
            text: b.text,
            ...(stamp ? { at: stamp } : {})
          })
        } else if (b.type === 'tool_use') {
          const input = (b.input ?? {}) as Record<string, unknown>
          out.push({
            t: 'tool-use',
            id: String(b.id),
            name: String(b.name),
            input,
            parentId: m.parent_tool_use_id
          })
          if (b.name === 'TodoWrite' && Array.isArray(input.todos)) {
            out.push({ t: 'todos', todos: input.todos as TodoItem[] })
          }
        }
      })
    }
  }
  return out
}
