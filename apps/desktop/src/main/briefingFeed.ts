import { net } from 'electron'
import type { BriefingFeed, BriefingNews, BriefingWeather } from '../shared/types'
import { askOnce } from './claude/helper'

/** The briefing's weather and news are always written by Haiku, whatever model the user picked */
export const BRIEFING_MODEL = 'claude-haiku-5-5'

const CITIES = [
  { city: 'Hsinchu', lat: 24.8, lon: 120.97 },
  { city: 'Taipei', lat: 25.03, lon: 121.57 }
]

/** Hard-news feeds only (no entertainment or sport sections) */
const FEEDS: { name: string; region: 'TW' | 'INT'; url: string }[] = [
  { name: 'BBC', region: 'INT', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { name: 'BBC Business', region: 'INT', url: 'https://feeds.bbci.co.uk/news/business/rss.xml' },
  { name: 'DW', region: 'INT', url: 'https://rss.dw.com/rdf/rss-en-world' },
  { name: 'CNA', region: 'TW', url: 'https://feeds.feedburner.com/rsscna/politics' },
  { name: 'CNA World', region: 'TW', url: 'https://feeds.feedburner.com/rsscna/intworld' },
  { name: 'CNA Finance', region: 'TW', url: 'https://feeds.feedburner.com/rsscna/finance' },
  { name: 'PTS', region: 'TW', url: 'https://news.pts.org.tw/xml/newsfeed.xml' }
]
const PER_FEED = 8

const get = async (url: string, ms = 10_000): Promise<string> => {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  try {
    const res = await net.fetch(url, { signal: ctl.signal })
    if (!res.ok) throw new Error(`${res.status}`)
    return await res.text()
  } finally {
    clearTimeout(timer)
  }
}

const decode = (s: string): string =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()

/** Titles of the newest items of an RSS / RDF feed */
export function feedTitles(xml: string, limit = PER_FEED): string[] {
  const out: string[] = []
  for (const m of xml.matchAll(/<(?:item|entry)[\s>][\s\S]*?<\/(?:item|entry)>/g)) {
    const t = /<title[^>]*>([\s\S]*?)<\/title>/.exec(m[0])
    const title = t ? decode(t[1]) : ''
    if (title) out.push(title)
    if (out.length >= limit) break
  }
  return out
}

interface Forecast {
  city: string
  now: number
  max: number
  min: number
  rainChance: number
  rainMm: number
}

async function forecast(c: (typeof CITIES)[number]): Promise<Forecast> {
  const q = `latitude=${c.lat}&longitude=${c.lon}&timezone=Asia%2FTaipei&forecast_days=1&current=temperature_2m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum`
  const j = JSON.parse(await get(`https://api.open-meteo.com/v1/forecast?${q}`))
  return {
    city: c.city,
    now: Math.round(j.current.temperature_2m),
    max: Math.round(j.daily.temperature_2m_max[0]),
    min: Math.round(j.daily.temperature_2m_min[0]),
    rainChance: Math.round(j.daily.precipitation_probability_max[0] ?? 0),
    rainMm: Math.round((j.daily.precipitation_sum[0] ?? 0) * 10) / 10
  }
}

/** The same facts without the model, for when it fails */
const plainLine = (f: Forecast): string =>
  `${f.min}–${f.max}°C (now ${f.now}°), rain ${f.rainChance}%${f.rainMm ? ` · ${f.rainMm} mm` : ''}`

const SYSTEM = `You are the news and weather desk of a morning briefing. The message holds today's weather figures and the newest headlines of several outlets (BBC, DW, CNA, PTS), each tagged TW or INT.
Write JSON only:
{"weather":[{"city":"Hsinchu","line":"…"},{"city":"Taipei","line":"…"}],"news":[{"text":"…","region":"TW"|"INT","sources":["BBC"]}]}
- weather: one short English line per city with the temperature range and the rain (chance, and whether to take an umbrella), e.g. "24–29°C, 60% rain, take an umbrella". Use only the figures given.
- news: exactly 5 items that are the most important hard news of the day, each synthesizing the headlines that cover the same story or theme (not a copy of one headline), written in Traditional Chinese (繁體中文, Taiwan wording; keep well-known proper nouns recognisable), at most 2 short sentences (each ending with 。). At least 2 items must be region "INT" and at least 2 "TW" (translate BBC / DW headlines into Traditional Chinese). "sources" lists the outlets whose headlines you used.
- Hard news only: politics, world events, economy, disasters, science, health. Skip entertainment, sport, celebrity, lottery, lifestyle. Use only what the headlines say; never invent details.`

const clip2 = (s: string): string => {
  const parts = s.match(/[^.!?。！？]+[.!?。！？]+\s*|[^.!?。！？]+$/g) ?? [s]
  return parts.slice(0, 2).join('').trim()
}

function parseDigest(text: string): { weather: BriefingWeather[]; news: BriefingNews[] } | null {
  const m = /\{[\s\S]*\}/.exec(text)
  if (!m) return null
  try {
    const j = JSON.parse(m[0])
    const weather: BriefingWeather[] = (Array.isArray(j.weather) ? j.weather : [])
      .filter((w: BriefingWeather) => w?.city && w?.line)
      .map((w: BriefingWeather) => ({ city: String(w.city), line: String(w.line) }))
    const news: BriefingNews[] = (Array.isArray(j.news) ? j.news : [])
      .filter((n: BriefingNews) => n?.text)
      .slice(0, 5)
      .map((n: BriefingNews) => ({
        text: clip2(String(n.text)),
        region: n.region === 'TW' ? 'TW' : 'INT',
        sources: Array.isArray(n.sources) ? n.sources.map(String).slice(0, 3) : []
      }))
    return { weather, news }
  } catch {
    return null
  }
}

/** Today's weather (Open-Meteo) and news (RSS headlines), put together by Haiku. Null when nothing came. */
export async function fetchBriefingFeed(): Promise<BriefingFeed | null> {
  const [fc, heads] = await Promise.all([
    Promise.allSettled(CITIES.map(forecast)),
    Promise.allSettled(FEEDS.map(async (f) => ({ f, titles: feedTitles(await get(f.url)) })))
  ])
  const forecasts = fc.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  const feeds = heads.flatMap((r) =>
    r.status === 'fulfilled' && r.value.titles.length ? [r.value] : []
  )
  if (!forecasts.length && !feeds.length) return null

  const prompt = [
    'Weather today:',
    ...forecasts.map(
      (f) =>
        `${f.city}: min ${f.min}°C, max ${f.max}°C, now ${f.now}°C, rain chance ${f.rainChance}%, rain ${f.rainMm} mm`
    ),
    '',
    'Headlines:',
    ...feeds.map(
      ({ f, titles }) => `[${f.region}] ${f.name}:\n${titles.map((t) => `- ${t}`).join('\n')}`
    ),
    '',
    'Write the JSON now.'
  ].join('\n')

  let digest: ReturnType<typeof parseDigest> = null
  try {
    const out = await Promise.race([
      askOnce(SYSTEM, prompt, BRIEFING_MODEL, 'briefing'),
      new Promise<string>((_, rej) => setTimeout(() => rej(new Error('timeout')), 40_000))
    ])
    digest = parseDigest(out)
  } catch (err) {
    console.error('[briefing] digest failed:', err)
  }
  const weather = digest?.weather.length
    ? digest.weather
    : forecasts.map((f) => ({ city: f.city, line: plainLine(f) }))
  const news = digest?.news ?? []
  return weather.length || news.length ? { weather, news } : null
}
