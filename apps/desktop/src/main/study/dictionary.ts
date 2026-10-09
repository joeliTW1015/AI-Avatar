import { net } from 'electron'

/**
 * Word / phrase lookup for the study reader's Translate: a dictionary request answers in well
 * under a second, where a Haiku call takes seconds. Only short English terms go out; a passage,
 * a non-English selection or a word the dictionary does not know returns null, and the caller
 * falls back to Haiku.
 */

// Chromium's network stack (net.fetch): Node's own fetch is refused with 429 by this endpoint
const ENDPOINT = 'https://translate.googleapis.com/translate_a/single'
/** One to three English words (letters, hyphens, apostrophes), at most 40 characters */
const TERM = /^[A-Za-z][A-Za-z'’-]*(?: [A-Za-z][A-Za-z'’-]*){0,2}$/
const SIMPLIFIED =
  /[这们说时来为个关发现问题学习数据没对会过还进动经应实种样头见让务业东车书开门听语认识]/
const POS: Record<string, string> = {
  noun: '名詞',
  verb: '動詞',
  adjective: '形容詞',
  adverb: '副詞',
  preposition: '介系詞',
  conjunction: '連接詞',
  pronoun: '代名詞',
  interjection: '感嘆詞',
  determiner: '限定詞',
  abbreviation: '縮寫',
  article: '冠詞',
  particle: '助詞',
  prefix: '字首',
  suffix: '字尾'
}

type Dict = [string, string[]]

/** Is this selection a short English term the dictionary can answer? */
export function isTerm(text: string): boolean {
  const t = text.trim().replace(/\s+/g, ' ')
  return t.length <= 40 && TERM.test(t)
}

/** "word（譯）" plus the meanings by part of speech; null when unknown, unreachable or off. */
export async function lookup(text: string): Promise<string | null> {
  const term = text.trim().replace(/\s+/g, ' ')
  if (!isTerm(term)) return null
  try {
    const url = new URL(ENDPOINT)
    for (const [k, v] of Object.entries({ client: 'gtx', sl: 'en', tl: 'zh-TW', q: term }))
      url.searchParams.set(k, v)
    url.searchParams.append('dt', 't')
    url.searchParams.append('dt', 'bd')
    const res = await net.fetch(url.toString(), { signal: AbortSignal.timeout(4000) })
    if (!res.ok) return null
    const data = (await res.json()) as unknown[]
    const main = (data[0] as [string, string][] | null)?.[0]?.[0]?.trim()
    // An unknown word comes back unchanged (or with a letter changed: a guessed spelling)
    if (!main || main.toLowerCase() === term.toLowerCase() || !/[㐀-鿿]/.test(main)) return null
    const lines = ((data[1] as unknown[][] | null) ?? [])
      .slice(0, 4)
      .map((d) => {
        const [pos, words] = d as unknown as Dict
        return `${POS[pos] ?? pos}\u3000${words.slice(0, 4).join('、')}`
      })
      .join('\n')
    const out = `${term}（${main}）${lines ? `\n${lines}` : ''}`
    return SIMPLIFIED.test(out) ? null : out
  } catch {
    return null
  }
}
