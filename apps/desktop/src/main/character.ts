import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { app } from 'electron'
import type {
  CharacterBundle,
  CharacterConfig,
  CharacterInfo,
  SpokenLine,
  VoiceCandidate
} from '../shared/types'

export interface Character {
  id: string
  dir: string
  config: CharacterConfig
  persona: string
}

const line = (speech: string, subtitle?: string): SpokenLine => ({ speech, subtitle })

/** English speech with Traditional Chinese subtitles; characters can override any key. */
const DEFAULT_LINES: Record<string, SpokenLine[]> = {
  ack: [
    line('On it.', '收到。'),
    line('Let me take a look.', '我來看看。'),
    line('Starting now.', '現在開始。')
  ],
  permission: [
    line('I need your approval for this.', '這一步需要你的批准。'),
    line('Please confirm this action.', '請確認這個操作。')
  ],
  plan: [
    line("I've drafted a plan. Please take a look.", '我擬好計畫了，請看一下。'),
    line("Here's my plan. Tell me what you think.", '這是我的計畫，告訴我你的想法。')
  ],
  welcome: [line('Welcome back.', '歡迎回來。')],
  // Closing the app (the shutdown sequence)
  farewell: [
    line('Shutting down. Thank you for choosing CyberLife.', '正在關機。感謝您選擇 CyberLife。'),
    line("Goodbye for now. I'll be here when you come back.", '先說再見了，你回來時我會在這裡。'),
    line('Session ended. Please take care of yourself.', '工作階段結束，請好好照顧自己。'),
    line('Rest well. CyberLife will keep everything safe.', '好好休息，CyberLife 會保管好一切。')
  ],
  farewellNight: [
    line("It's late. Please get some sleep. Goodnight.", '很晚了，請去睡一下吧。晚安。'),
    line('Goodnight. I hope tomorrow is kind to you.', '晚安，希望明天對你溫柔一點。')
  ],
  // Plan usage limit: refused, waiting for it to come back, continuing
  limitHit: [line("We've reached the usage limit for now.", '目前已達用量上限。')],
  limitAuto: [line("I'll continue as soon as usage returns.", '用量恢復後，我會自動繼續。')],
  limitBack: [line('Usage has returned. Continuing.', '用量已恢復，繼續進行。')],
  idle: [line("I'm still here, whenever you're ready.", '我還在這裡，隨時等你。')],
  interrupt: [line('Stopping now.', '已停止。'), line('Understood. Stopped.', '了解，已中斷。')],
  // Talk mode (hands-free conversation)
  talkOff: [
    line("I'll stop listening for now. Call me when you need me.", '我先不聽了，需要時再叫我。')
  ],
  needsClick: [line('This one needs your click.', '這個要你親自點選確認。')],
  sayAllowOrDeny: [line('Say allow, or deny.', '請說允許，或拒絕。')],
  noSession: [
    line(
      'Please open a session first, then I can take that down.',
      '請先開一個 Session，我才能幫你輸入。'
    )
  ],
  'tool:Read': [line('Reading the file.', '正在讀取檔案。')],
  'tool:Edit': [line('Making changes.', '正在修改。')],
  'tool:Write': [line('Creating the file.', '正在建立檔案。')],
  'tool:Bash': [line('Running a command.', '執行指令中。')],
  'tool:Grep': [line('Searching.', '搜尋中。')],
  'tool:Glob': [line('Scanning the project.', '掃描專案結構。')],
  'tool:WebSearch': [line('Searching the web.', '上網查詢中。')],
  'tool:WebFetch': [line('Reading the page.', '讀取網頁中。')],
  'tool:Task': [line('Sending a helper.', '派出分身處理。')],
  'tool:Agent': [line('Sending a helper.', '派出分身處理。')]
}

const DEFAULT_CONFIG: CharacterConfig = {
  name: 'Default',
  model: 'model.vrm',
  animations: {},
  voice: { engine: 'gpt-sovits', refAudio: 'voice_ref.wav', promptText: '', promptLang: 'en' },
  lines: {}
}

/**
 * The repo checkout holding characters, services and assets: apps/desktop's grandparent in dev;
 * the packaged app (an AppImage) points back at the checkout it was built from, or $AVATAR_HOME.
 */
export function repoRoot(): string {
  if (process.env.AVATAR_HOME) return resolve(process.env.AVATAR_HOME)
  return app.isPackaged ? __REPO_ROOT__ : resolve(app.getAppPath(), '../..')
}

export function charactersRoot(): string {
  if (process.env.AVATAR_CHARACTERS_DIR) return resolve(process.env.AVATAR_CHARACTERS_DIR)
  return join(repoRoot(), 'characters')
}

/** Stage backgrounds (fetched by services/scenes/fetch-scenes.sh) */
export function scenesRoot(): string {
  if (process.env.AVATAR_SCENES_DIR) return resolve(process.env.AVATAR_SCENES_DIR)
  return join(repoRoot(), 'assets', 'scenes')
}

function characterDir(id: string): string {
  const dir = resolve(charactersRoot(), id)
  const r = relative(charactersRoot(), dir)
  if (!r || r.startsWith('..') || isAbsolute(r)) throw new Error(`Invalid character id: ${id}`)
  return dir
}

/** Accept both the old string lines and { speech, subtitle } objects. */
function normalizeLines(raw: unknown): Record<string, SpokenLine[]> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, SpokenLine[]> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (!Array.isArray(v)) continue
    out[k] = v
      .map((x) => (typeof x === 'string' ? { speech: x } : x))
      .filter((x): x is SpokenLine => !!x && typeof x.speech === 'string' && x.speech.trim() !== '')
  }
  return out
}

/**
 * character.json as written. A broken file must not stop the app from starting (loading falls
 * back to the defaults), but saving over it would lose the user's edits: `strict` throws instead.
 */
function readRawConfig(dir: string, strict = false): Partial<CharacterConfig> {
  const p = join(dir, 'character.json')
  if (!existsSync(p)) return {}
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as Partial<CharacterConfig>
  } catch (err) {
    if (strict) throw new Error(`character.json is not valid JSON, fix it first (${p})`)
    console.error('[character] unreadable character.json, using defaults:', err)
    return {}
  }
}

/** The wake word's spellings: character.json `wake`, else just the character's name. */
function wakeOf(raw: Partial<CharacterConfig>): NonNullable<CharacterConfig['wake']> {
  const words = Array.isArray(raw.wake?.words)
    ? raw.wake.words.filter((w): w is string => typeof w === 'string' && w.trim() !== '')
    : []
  if (!words.length && raw.name) words.push(raw.name)
  const lang = raw.wake?.lang ?? (/^[ -~]+$/.test(words[0] ?? '') ? 'en' : 'zh')
  return { words, lang }
}

export function loadCharacter(id: string): Character {
  const dir = characterDir(id)
  const raw = readRawConfig(dir)
  const config: CharacterConfig = {
    ...DEFAULT_CONFIG,
    ...raw,
    voice: { ...DEFAULT_CONFIG.voice, ...raw.voice },
    lines: { ...DEFAULT_LINES, ...normalizeLines(raw.lines) },
    wake: wakeOf(raw)
  }
  const personaPath = join(dir, 'persona.md')
  const persona = existsSync(personaPath) ? readFileSync(personaPath, 'utf8') : ''
  return { id, dir, config, persona }
}

/**
 * The other characters, for a prompt: they share the user's memory and chat pages, so each knows
 * who the others are ('' when there are none).
 */
export function othersBlock(ch: Character): string {
  const others = otherCharacters(ch)
  if (!others.length) return ''
  return [
    'Other characters the user also talks to in this app (one at a time on screen; you all share what you remember about the user, but each of you is yourself):',
    ...others.map((o) => `- ${o.name}${o.summary ? `: ${o.summary}` : ''}`)
  ].join('\n')
}

export function otherCharacters(ch: Character): CharacterConfig[] {
  return listCharacters()
    .filter((c) => c.id !== ch.id)
    .map((c) => loadCharacter(c.id).config)
}

export function listCharacters(): { id: string; name: string }[] {
  const root = charactersRoot()
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, d.name, 'character.json')))
    .map((d) => ({ id: d.name, name: loadCharacter(d.name).config.name }))
}

/** Editable view: only what the character file sets itself (defaults are not written back). */
export function getBundle(id: string): CharacterBundle {
  const ch = loadCharacter(id)
  const raw = readRawConfig(ch.dir)
  return {
    id,
    config: { ...ch.config, lines: { ...DEFAULT_LINES, ...normalizeLines(raw.lines) } },
    persona: ch.persona
  }
}

export function saveCharacter(
  id: string,
  data: { config?: Partial<CharacterConfig>; persona?: string }
): void {
  const dir = characterDir(id)
  if (data.config) {
    const raw = readRawConfig(dir, true)
    const next = { ...raw, ...data.config, voice: { ...raw.voice, ...data.config.voice } }
    writeFileSync(join(dir, 'character.json'), JSON.stringify(next, null, 2) + '\n')
  }
  if (data.persona !== undefined) writeFileSync(join(dir, 'persona.md'), data.persona)
}

export function listVoiceCandidates(id: string): VoiceCandidate[] {
  const p = join(characterDir(id), 'voice', 'candidates', 'candidates.json')
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as VoiceCandidate[]) : []
}

/** Make an extracted candidate the reference clip, with its transcript as the prompt text. */
export function useVoiceCandidate(id: string, file: string): void {
  const dir = characterDir(id)
  const cand = listVoiceCandidates(id).find((c) => c.file === file)
  if (!cand) throw new Error(`Unknown candidate: ${file}`)
  copyFileSync(join(dir, cand.file), join(dir, 'voice_ref.wav'))
  saveCharacter(id, {
    config: {
      voice: {
        ...readRawConfig(dir, true).voice,
        refAudio: 'voice_ref.wav',
        promptText: cand.text
      } as CharacterConfig['voice']
    }
  })
}

/** avatar:// URLs for the renderer; assets may live in a sibling folder (e.g. ../_shared). */
export function characterInfo(ch: Character): CharacterInfo {
  const root = charactersRoot()
  const toUrl = (p: string): string =>
    `avatar://assets/${relative(root, resolve(ch.dir, p)).split(/[\\/]/).map(encodeURIComponent).join('/')}`
  return {
    name: ch.config.name,
    modelUrl: toUrl(ch.config.model),
    animations: Object.fromEntries(
      Object.entries(ch.config.animations).map(([k, v]) => [k, toUrl(v)])
    ),
    wake: ch.config.wake ?? { words: [ch.config.name], lang: 'en' },
    mouth: ch.config.mouth ?? 1
  }
}

export function pickLine(ch: Character, key: string): SpokenLine | null {
  const lines = ch.config.lines[key]
  if (!lines?.length) return null
  return lines[Math.floor(Math.random() * lines.length)]
}
