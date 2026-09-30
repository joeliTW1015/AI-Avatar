import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { Attachment, AttachmentSummary } from '../../shared/types'

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
}
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_PDF_BYTES = 20 * 1024 * 1024

/**
 * Load a file for a prompt. Images and PDFs within the API limits are inlined; anything else
 * (or anything too big) is passed as a path for Claude to open with its own tools.
 */
export function readAttachment(path: string): Attachment {
  const size = statSync(path).size
  const name = basename(path)
  const ext = extname(path).toLowerCase()
  const image = IMAGE_TYPES[ext]
  if (image && size <= MAX_IMAGE_BYTES) {
    return {
      kind: 'image',
      name,
      size,
      path,
      mediaType: image,
      data: readFileSync(path).toString('base64')
    }
  }
  if (ext === '.pdf' && size <= MAX_PDF_BYTES) {
    return {
      kind: 'pdf',
      name,
      size,
      path,
      mediaType: 'application/pdf',
      data: readFileSync(path).toString('base64')
    }
  }
  return { kind: 'file', name, size, path }
}

type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: ImageType; data: string } }
  | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } }

/** Build the user message content: inline blocks first, then the text with a list of file paths. */
export function buildContent(text: string, attachments: Attachment[]): ContentBlock[] {
  const blocks: ContentBlock[] = []
  const paths: string[] = []
  for (const a of attachments) {
    if (a.kind === 'image' && a.data && a.mediaType) {
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: a.mediaType as ImageType, data: a.data }
      })
    } else if (a.kind === 'pdf' && a.data) {
      blocks.push({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: a.data }
      })
    } else if (a.path) {
      paths.push(a.path)
    }
  }
  const fileList = paths.length
    ? `\n\nAttached files (read them with the Read tool):\n${paths.map((p) => `- ${p}`).join('\n')}`
    : ''
  blocks.push({ type: 'text', text: (text || '(see attached files)') + fileList })
  return blocks
}

export function summarize(attachments: Attachment[]): AttachmentSummary[] {
  return attachments.map((a) => ({
    kind: a.kind,
    name: a.name,
    preview: a.kind === 'image' && a.data ? `data:${a.mediaType};base64,${a.data}` : undefined
  }))
}
