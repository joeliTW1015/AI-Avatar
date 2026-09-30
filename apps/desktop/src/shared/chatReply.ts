import type { Emotion } from './types'

const EMOTIONS: Emotion[] = [
  'neutral',
  'happy',
  'pensive',
  'uneasy',
  'sad',
  'surprised',
  'relaxed',
  'angry',
  'thinking'
]

/** One sentence (or short group) of a chat reply, with its own emotion and subtitle. */
export interface ChatSegment {
  emotion: Emotion | null
  speech: string
  subtitle: string | null
}

const SUBTITLE = /\n?\s*(?:Subtitle|字幕)\s*[:：]\s*/i

const clean = (s: string): string =>
  s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Split a chat reply into segments. Each segment starts with an emotion tag and may be followed
 * by a subtitle line:
 *
 *     [happy] Hello again.
 *     Subtitle: 又見面了。
 *     [pensive] I was wondering how your day went.
 *     Subtitle: 我在想你今天過得怎麼樣。
 *
 * Tolerates a missing tag or subtitle and strips markdown the model may slip in (it is read aloud).
 */
export function parseChatReply(text: string): ChatSegment[] {
  const parts = text.trim().split(/(?=\[[a-zA-Z]+\])/)
  const out: ChatSegment[] = []
  for (const part of parts) {
    let t = part.trim()
    if (!t) continue
    let emotion: Emotion | null = null
    const tag = t.match(/^\[([a-zA-Z]+)\]\s*/)
    if (tag) {
      const e = tag[1].toLowerCase() as Emotion
      if (EMOTIONS.includes(e)) emotion = e
      t = t.slice(tag[0].length)
    }
    const [speech, ...rest] = t.split(SUBTITLE)
    const seg = {
      emotion,
      speech: clean(speech),
      subtitle: rest.length ? clean(rest.join(' ')) : null
    }
    if (seg.speech) out.push(seg)
  }
  return out
}
