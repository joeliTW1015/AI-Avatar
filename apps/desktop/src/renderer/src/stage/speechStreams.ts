import type { PcmChunk } from './lipSync'

interface Entry {
  chunks: PcmChunk[]
  ended: boolean
  wake: (() => void) | null
}

const MAX_ENTRIES = 4
const streams = new Map<string, Entry>()

function entry(id: string): Entry {
  let e = streams.get(id)
  if (!e) {
    e = { chunks: [], ended: false, wake: null }
    streams.set(id, e)
    // Lines that were never played (superseded before the stage picked them up) are dropped.
    while (streams.size > MAX_ENTRIES) streams.delete(streams.keys().next().value!)
  }
  return e
}

/** Audio for streaming lines arrives as events; the stage reads it as an async iterable. */
export const speechStreams = {
  push(id: string, chunk: PcmChunk): void {
    const e = entry(id)
    e.chunks.push(chunk)
    e.wake?.()
  },

  end(id: string): void {
    const e = entry(id)
    e.ended = true
    e.wake?.()
  },

  /** End every stream except `keep` (a newer line started). */
  endOthers(keep: string): void {
    for (const id of streams.keys()) if (id !== keep) this.end(id)
  },

  async *read(id: string): AsyncGenerator<PcmChunk> {
    const e = entry(id)
    try {
      for (;;) {
        const c = e.chunks.shift()
        if (c) yield c
        else if (e.ended) return
        else await new Promise<void>((r) => (e.wake = r))
        e.wake = null
      }
    } finally {
      streams.delete(id)
    }
  }
}
