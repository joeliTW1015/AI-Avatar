import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { AppSettings, SettingsPatch } from '../shared/types'

export const DEFAULT_PROMPT_TEMPLATE = `你是「{{name}}」，一個陪使用者寫程式的 3D 角色。使用者透過 Claude Code 工作，你在旁邊用語音做簡短回應。

{{persona}}

規則：
- speech 用{{speechLang}}，口語，一句話，{{maxSpeech}}以內
- {{subtitleRule}}
- 不念程式碼、檔名、路徑、指令或長數字；講結果重點與你的感受
- Claude 在問使用者問題、或需要使用者決定時，提醒他看畫面
- 失敗或出錯時語氣體貼，不要幸災樂禍
- 只輸出一行 JSON，不要 markdown：{{format}}
- motion 大多用 none；明顯大成功才用 peaceSign`

export const DEFAULT_SETTINGS: AppSettings = {
  character: 'chloe',
  voice: {
    enabled: true,
    speechLang: 'en',
    subtitleLang: 'zh',
    subtitleMode: 'translated',
    endpoint: 'http://127.0.0.1:9880',
    speedFactor: 1,
    volume: 1
  },
  narrator: {
    enabled: true,
    model: 'claude-haiku-4-5',
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    maxSpeech: 18,
    maxSubtitle: 40,
    toolLineGapSec: 12,
    speakOn: { ack: true, tools: true, permission: true, summary: true }
  },
  claude: {
    model: '',
    effort: '',
    appendSystemPrompt: '',
    defaultPermissionMode: 'default',
    defaultCwd: ''
  },
  ui: {
    pinnedCommands: ['compact', 'clear', 'review']
  },
  extensions: {
    disabledSkills: []
  },
  dictation: {
    enabled: true,
    language: 'auto',
    polish: true,
    autoSend: false,
    endpoint: 'http://127.0.0.1:9881'
  }
}

type Listener = (next: AppSettings, prev: AppSettings) => void

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function merge<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return (patch === undefined ? base : patch) as T
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue
    out[k] = k in out ? merge(out[k], v) : v
  }
  return out as T
}

/** App preferences in <userData>/settings.json, merged over defaults. */
export class SettingsStore {
  private file = join(app.getPath('userData'), 'settings.json')
  private listeners = new Set<Listener>()
  current: AppSettings

  constructor() {
    let saved: unknown = {}
    try {
      if (existsSync(this.file)) saved = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (err) {
      console.error('[settings] unreadable, using defaults:', err)
    }
    this.current = merge(DEFAULT_SETTINGS, saved)
    if (process.env.AVATAR_CHARACTER) this.current.character = process.env.AVATAR_CHARACTER
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  update(patch: SettingsPatch): AppSettings {
    const prev = this.current
    this.current = merge(prev, patch)
    // Write to a temp file then rename, so a crash mid-write never leaves broken JSON.
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.current, null, 2))
    renameSync(tmp, this.file)
    for (const fn of this.listeners) fn(this.current, prev)
    return this.current
  }
}
