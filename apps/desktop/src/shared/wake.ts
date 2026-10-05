/** Wake word: "Hey <name>" at the start of what Whisper heard. Spellings come from the character. */

/** Whisper's confidence (mean exp(avg_logprob)) below which a match is taken as a hallucination */
export const WAKE_MIN_CONF = 0.45

const GREETING =
  /^[\s\p{P}]*(?:hey|hay|hi|hello|okay|ok|嘿|嗨|黑|哈囉|哈嘍|欸|喂)(?![a-z])[\s\p{P}]*/iu
const LATIN_TOKEN = /^[\s\p{P}]*([a-zÀ-ɏ0-9]+)[\s\p{P}]*/iu
const LATIN_WORD = /^[a-zÀ-ɏ0-9]+$/i

/** Lowercase without accents (Chloé = chloe) */
const norm = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return row[b.length]
}

/**
 * How much of `text` is "Hey <name>" (greeting, name and the punctuation around them), or null
 * when it doesn't start that way. Without a greeting only the bare name counts ("Chloe." alone),
 * so ordinary sentences that merely mention her don't wake her. Names of 4+ letters allow one
 * wrong letter.
 */
export function wakeLead(text: string, words: string[]): { rest: string } | null {
  const greeting = GREETING.exec(text)
  const from = greeting ? greeting[0].length : 0
  const tail = text.slice(from)
  for (const w of words) {
    if (!w.trim()) continue
    let used = -1
    if (LATIN_WORD.test(w.trim())) {
      const tok = LATIN_TOKEN.exec(tail)
      const want = norm(w.trim())
      if (tok && distance(norm(tok[1]), want) <= (want.length >= 4 ? 1 : 0)) used = tok[0].length
    } else {
      const lead = /^[\s\p{P}]*/u.exec(tail)![0].length
      if (tail.slice(lead).startsWith(w.trim()))
        used =
          lead +
          w.trim().length +
          /^[\s\p{P}]*/u.exec(tail.slice(lead + w.trim().length))![0].length
    }
    if (used < 0) continue
    const rest = tail.slice(used)
    if (greeting || !rest.trim()) return { rest }
  }
  return null
}

/** Whether `text` (with Whisper's confidence) is a wake call. */
export function matchWake(text: string, words: string[], conf: number): boolean {
  return conf >= WAKE_MIN_CONF && wakeLead(text, words) !== null
}

/** `text` without the leading "Hey <name>," (unchanged when it isn't there). */
export function stripWake(text: string, words: string[]): string {
  const lead = wakeLead(text, words)
  return (lead ? lead.rest : text).trim()
}
