import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'

const stream = (file: string, start?: number, end?: number): ReadableStream =>
  Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream

/**
 * A file as a protocol response that answers byte ranges (206): the music player seeks with
 * them, and Spark streams the pages of a big LoD scan (.rad) the same way.
 */
export function fileResponse(req: Request, file: string, type: string): Response {
  let size: number
  try {
    const st = statSync(file)
    if (!st.isFile()) throw new Error('not a file')
    size = st.size
  } catch {
    return new Response('Not found', { status: 404 })
  }
  const headers = new Headers({
    'content-type': type,
    'accept-ranges': 'bytes',
    // Pages read it from another origin (Web Audio for music, fetch for scans).
    'access-control-allow-origin': '*'
  })
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '')
  if (!range || (!range[1] && !range[2])) {
    headers.set('content-length', String(size))
    return new Response(stream(file), { status: 200, headers })
  }
  let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
  let end = range[1] && range[2] ? Number(range[2]) : size - 1
  end = Math.min(end, size - 1)
  if (start > end || start >= size) {
    headers.set('content-range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }
  start = Math.max(0, start)
  headers.set('content-range', `bytes ${start}-${end}/${size}`)
  headers.set('content-length', String(end - start + 1))
  return new Response(stream(file, start, end), { status: 206, headers })
}
