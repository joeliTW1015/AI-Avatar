import { ALARM_SOUNDS } from './alarms'
import type { SettingsPage } from './settingsPages'
import type { ThemeChoice } from './types'

/** What Chloe (her app tools) and the spoken commands can do to the interface */

export type PanelId =
  'settings' | 'sessions' | 'git' | 'usage' | 'extensions' | 'timers' | 'todos' | 'newpage'

export const PANELS: Record<PanelId, { name: string; zh: string }> = {
  settings: { name: 'Settings', zh: '設定' },
  sessions: { name: 'Sessions', zh: '對話列表' },
  git: { name: 'Git', zh: 'Git' },
  usage: { name: 'Usage', zh: '用量' },
  extensions: { name: 'Extensions', zh: '擴充（MCP、技能、外掛）' },
  timers: { name: 'Reminders', zh: '提醒／計時器' },
  todos: { name: 'To-do list', zh: '待辦清單' },
  newpage: { name: 'New page', zh: '新頁面對話框' }
}

export const PANEL_IDS = Object.keys(PANELS) as PanelId[]

export type UiAction =
  | { t: 'panel'; panel: PanelId; open: boolean; page?: SettingsPage }
  /** Show this page (a tab id) */
  | { t: 'page'; id: string }
  | { t: 'pet'; open: boolean }
  | { t: 'talk'; on: boolean }
  /** Stop what the active page is doing */
  | { t: 'interrupt' }

/** The page "next", "previous", a number (1-based) or a name points at; null when none fits */
export function resolvePage(
  tabs: { id: string; name: string }[],
  activeId: string,
  to: string
): string | null {
  if (!tabs.length) return null
  const i = tabs.findIndex((t) => t.id === activeId)
  const q = to.trim().toLowerCase()
  if (q === 'next') return tabs[(i + 1) % tabs.length].id
  if (q === 'previous' || q === 'prev') return tabs[(i - 1 + tabs.length) % tabs.length].id
  if (/^\d+$/.test(q)) return tabs[Number(q) - 1]?.id ?? null
  const exact = tabs.find((t) => t.name.toLowerCase() === q)
  return (exact ?? tabs.find((t) => t.name.toLowerCase().includes(q)))?.id ?? null
}

/* ---------- settings she may change ---------- */

interface SettingDef {
  desc: string
  /** The (deep) settings patch for `value`, or an error message */
  make: (value: string | number | boolean) => Record<string, unknown> | string
}

const level = (v: string | number | boolean): number | null => {
  const n = typeof v === 'number' ? v : Number(String(v).replace('%', ''))
  if (!Number.isFinite(n)) return null
  return Math.min(1, Math.max(0, n > 1 ? n / 100 : n))
}
const flag = (v: string | number | boolean): boolean | null => {
  if (typeof v === 'boolean') return v
  const s = String(v).toLowerCase()
  if (['true', 'on', 'yes', '1', '開', '開啟'].includes(s)) return true
  if (['false', 'off', 'no', '0', '關', '關閉'].includes(s)) return false
  return null
}

export const SETTING_DEFS: Record<string, SettingDef> = {
  voiceVolume: {
    desc: 'her speaking voice, 0–100 (%)',
    make: (v) => {
      const n = level(v)
      return n === null ? 'Give a number from 0 to 100.' : { voice: { volume: n } }
    }
  },
  musicVolume: {
    desc: 'music, 0–100 (%)',
    make: (v) => {
      const n = level(v)
      return n === null ? 'Give a number from 0 to 100.' : { music: { volume: n } }
    }
  },
  duck: {
    desc: 'lower the music while she speaks, on/off',
    make: (v) => {
      const f = flag(v)
      return f === null ? 'Give on or off.' : { music: { duck: f } }
    }
  },
  sfx: {
    desc: 'interface sounds, on/off',
    make: (v) => {
      const f = flag(v)
      return f === null ? 'Give on or off.' : { ui: { sfx: { enabled: f } } }
    }
  },
  sfxVolume: {
    desc: 'interface sound volume, 0–100 (%)',
    make: (v) => {
      const n = level(v)
      return n === null ? 'Give a number from 0 to 100.' : { ui: { sfx: { volume: n } } }
    }
  },
  alarmVolume: {
    desc: 'reminder alarm volume, 10–100 (%)',
    make: (v) => {
      const n = level(v)
      return n === null
        ? 'Give a number from 10 to 100.'
        : { ui: { alarm: { volume: Math.max(0.1, n) } } }
    }
  },
  alarmSound: {
    desc: `reminder alarm sound: ${ALARM_SOUNDS.map((s) => s.id).join(', ')}`,
    make: (v) => {
      const id = String(v).toLowerCase()
      return ALARM_SOUNDS.some((s) => s.id === id)
        ? { ui: { alarm: { sound: id } } }
        : `Unknown alarm sound. Choose one of: ${ALARM_SOUNDS.map((s) => s.id).join(', ')}.`
    }
  },
  englishLearning: {
    desc: 'English Learning Mode (英文學習模式, chat pages): dictation kept as spoken and you correct their grammar and word choice, on/off',
    make: (v) => {
      const f = flag(v)
      return f === null ? 'Give on or off.' : { chat: { englishLearning: f } }
    }
  },
  stage3d: {
    desc: 'the 3D stage — model and background — on/off (off: a plain stage — light grey, deep blue in dark mode — with a blue ring that pulses while you speak; saves the GPU)',
    make: (v) => {
      const f = flag(v)
      return f === null ? 'Give on or off.' : { ui: { stage3d: f } }
    }
  },
  theme: {
    desc: 'interface colours: light, dark (Tokyo Night) or system (follow the desktop)',
    make: (v) => {
      const s = String(v).toLowerCase()
      return ['light', 'dark', 'system'].includes(s)
        ? { ui: { theme: s as ThemeChoice } }
        : 'Choose light, dark or system.'
    }
  },
  subtitleLang: {
    desc: 'subtitle language: en, zh or off',
    make: (v) => {
      const s = String(v).toLowerCase()
      return ['en', 'zh', 'off'].includes(s)
        ? { voice: { subtitleLang: s as 'en' | 'zh' | 'off' } }
        : 'Choose en, zh or off.'
    }
  },
  speechSpeed: {
    desc: 'speaking speed, 0.6–1.5 (1 = normal)',
    make: (v) => {
      const n = Number(v)
      return Number.isFinite(n)
        ? { voice: { speedFactor: Math.min(1.5, Math.max(0.6, n)) } }
        : 'Give a number from 0.6 to 1.5.'
    }
  },
  speech: {
    desc: 'speak aloud (off: subtitles only), on/off',
    make: (v) => {
      const f = flag(v)
      return f === null ? 'Give on or off.' : { voice: { enabled: f } }
    }
  },
  idleTalk: {
    desc: 'speak on her own when idle, on/off',
    make: (v) => {
      const f = flag(v)
      return f === null ? 'Give on or off.' : { narrator: { speakOn: { idle: f } } }
    }
  }
}

export const SETTING_LIST = Object.entries(SETTING_DEFS)
  .map(([k, d]) => `${k} — ${d.desc}`)
  .join('\n')
