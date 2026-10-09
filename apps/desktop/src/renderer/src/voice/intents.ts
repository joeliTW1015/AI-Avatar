import { PANELS, resolvePage, type PanelId } from '../../../shared/appControl'
import { findSettingsPage } from '../../../shared/settingsPages'
import { runUiAction } from '../hud/uiActions'
import { play } from '../hud/sfx'
import { useStore } from '../store/store'
import { TRAD_MAP } from './musicIntent'

/**
 * Short spoken commands for the app itself, run on the spot (no model, no tokens): open or close
 * panels and Settings pages, switch pages, pet and talk mode, volume, stop work, "remind me in
 * ten minutes to …", "add … to my to-do list". Anything longer or less clear goes to the page
 * and she uses her app tools. Music commands are in musicIntent.ts.
 */
export interface Intent {
  /** What was understood, for the "heard … → …" note */
  label: string
  run: () => void
}

/** Same clean-up as the music commands, but keeps the case (labels are shown as said) */
const clean = (s: string): string =>
  s
    .normalize('NFKC')
    .replace(/[一-鿿]/g, (c) => TRAD_MAP[c] ?? c)
    .replace(/^(chloe|connor|克蘿伊|克洛伊|康納|康諾)[,，\s]*/i, '')
    .replace(
      /^(請你|請|麻煩你|麻煩|幫我|可以|能不能|你可以|please|could you|can you|help me)\s*/gi,
      ''
    )
    .replace(/(please|謝謝|一下|吧|啦|喔|哦|呢|好嗎)/gi, '')
    .replace(/[\s,，。.!！?？、~～]+/g, ' ')
    .trim()

const OPEN = '(?:打開|開啟|開|顯示|看看|看|open|show)'
const CLOSE = '(?:關閉|關掉|關|收起|隱藏|close|hide)'

const NAMES: Record<PanelId, string> = {
  settings: '(?:設定|設置|settings?)',
  sessions: '(?:對話列表|會話列表|歷史對話|sessions?)',
  git: '(?:git|版本控制)',
  usage: '(?:用量|使用量|usage)',
  extensions: '(?:擴充功能|擴充|擴展|extensions?)',
  timers: '(?:提醒|提醒面板|計時器|計時|timers?|reminders?)',
  todos: '(?:待辦清單|待辦事項|待辦|to[- ]?do ?list|to[- ]?do|todos?)',
  newpage: '(?:新頁面|新分頁|新對話|new (?:page|tab|chat))'
}
const SUFFIX = '(?: ?(?:面板|頁面|視窗|panel|window|page))?'

const CN: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
}
/** "10", "十", "二十五", "半" (as 0.5) → a number */
function toNumber(s: string): number | null {
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s)
  if (s === '半') return 0.5
  const m = /^([一二兩三四五六七八九])?十([一二三四五六七八九])?$/.exec(s)
  if (m) return (m[1] ? CN[m[1]] : 1) * 10 + (m[2] ? CN[m[2]] : 0)
  return s.length === 1 && s in CN ? CN[s] : null
}
const UNIT_MIN: Record<string, number> = {
  分鐘: 1,
  分: 1,
  小時: 60,
  鐘頭: 60,
  秒: 1 / 60,
  minute: 1,
  minutes: 1,
  min: 1,
  mins: 1,
  hour: 60,
  hours: 60,
  second: 1 / 60,
  seconds: 1 / 60
}

const lastVolume: { music?: number; voice?: number } = {}

function volumeIntent(t: string): Intent | null {
  const music = /音樂|music/i.test(t)
  const voice = /語音|說話|你的聲音|your voice/i.test(t)
  const body = t.replace(/音樂|語音|說話|你的聲音|music|your voice/gi, '').replace(/\s+/g, '')
  const up =
    /^(音量|聲音|volume)?(大聲一點|大一點|大聲|調大|加大|大點|louder|turnitup|up|turnup(thevolume)?|volumeup)$/i
  const down =
    /^(音量|聲音|volume)?(小聲一點|小一點|小聲|調小|減小|小點|quieter|softer|turnitdown|down|turndown(thevolume)?|volumedown)$/i
  const set =
    /^(?:音量|聲音|volume)(?:調到|設為|設成|調成|到|setto|at)?(\d{1,3})%?$|^setvolumeto(\d{1,3})%?$/i
  const mute = /^(靜音|mute)$/i
  const unmute = /^(取消靜音|解除靜音|unmute)$/i
  const kind = (): 'music' | 'voice' => {
    if (music) return 'music'
    if (voice) return 'voice'
    return useStore.getState().music?.playing ? 'music' : 'voice'
  }
  const apply = (k: 'music' | 'voice', to: (cur: number) => number, label: string): Intent => ({
    label: `${k === 'music' ? 'music' : 'voice'} volume ${label}`,
    run: () => {
      const s = useStore.getState().settings
      if (!s) return
      const cur = k === 'music' ? s.music.volume : s.voice.volume
      const next = Math.min(1, Math.max(0, to(cur)))
      void window.api.updateSettings(
        k === 'music' ? { music: { volume: next } } : { voice: { volume: next } }
      )
    }
  })
  if (up.test(body)) return apply(kind(), (c) => c + 0.15, 'up')
  if (down.test(body)) return apply(kind(), (c) => c - 0.15, 'down')
  const m = set.exec(body)
  if (m) {
    const n = Math.min(100, Number(m[1] ?? m[2]))
    return apply(kind(), () => n / 100, `${n}%`)
  }
  if (mute.test(body)) {
    const k = kind()
    return apply(
      k,
      (c) => {
        lastVolume[k] = c || lastVolume[k]
        return 0
      },
      'muted'
    )
  }
  if (unmute.test(body)) {
    const k = kind()
    return apply(k, () => lastVolume[k] || 0.6, 'restored')
  }
  return null
}

/** The app command a short utterance is, if it is one */
export function appIntent(text: string): Intent | null {
  const t = clean(text)
  if (!t || t.length > 120) return null
  const tt = t.replace(/ /g, '')
  const st = useStore.getState()

  // Reminders: "10分鐘後提醒我喝水", "remind me in 20 minutes to stretch"
  let m =
    /^(\d+(?:\.\d+)?|[零一二兩三四五六七八九十半]+)個?(分鐘|分|小時|鐘頭|秒)(?:後|之後)(?:提醒我|叫我|通知我)(.+)$/.exec(
      tt
    )
  const en =
    /^remind me (?:in|after) (\d+(?:\.\d+)?|an?|half an) (minutes?|mins?|hours?|seconds?) (?:to |about |that )?(.+)$/i.exec(
      t
    )
  if (m || en) {
    const rawNum = m ? m[1] : en![1].toLowerCase()
    const n = /^an?$/.test(rawNum) ? 1 : rawNum === 'half an' ? 0.5 : toNumber(rawNum)
    const unit = UNIT_MIN[(m ? m[2] : en![2]).toLowerCase()]
    const label = (m ? m[3] : en![3])
      .trim()

      .slice(0, 80)
    if (n && unit && label) {
      const minutes = n * unit
      if (minutes >= 0.1 && minutes <= 1440)
        return {
          label: `reminder in ${Math.round(minutes * 10) / 10} min: ${label}`,
          run: () => void window.api.timersAdd({ label, minutes })
        }
    }
  }

  // To-do: "加入待辦 買牛奶", "add buy milk to my to-do list"
  m =
    /^(?:加入|新增|加|添加|記錄|建立)(?:一個|一項)?待辦(?:事項|清單)?[:：]?(.+)$/.exec(tt) ??
    /^待辦[:：](.+)$/.exec(tt)
  const todoEn =
    /^add (.+?) to (?:my |the )?(?:to[- ]?do|todo)(?: list)?$/i.exec(t) ??
    /^(?:add )?(?:a )?(?:to[- ]?do|todo)[: ]+(.+)$/i.exec(t)
  const todoZhTo = /^(?:把|將)(.+?)(?:加到|加入|放到|記到)待辦(?:清單|事項)?$/.exec(tt)
  const task = (m?.[1] ?? todoEn?.[1] ?? todoZhTo?.[1])?.trim()
  if (task && task.length <= 120)
    return {
      label: `to-do: ${task}`,
      run: () => void window.api.todosAdd(task).catch(() => undefined)
    }

  // Settings page: "打開鈴聲設定", "open alarm settings"
  m = new RegExp(`^${OPEN}(?:the |my )?(.+?) ?${NAMES.settings}(?:頁面|頁)?$`, 'i').exec(t)
  if (m) {
    const page = findSettingsPage(m[1])
    if (page)
      return {
        label: `settings → ${page}`,
        run: () => runUiAction({ t: 'panel', panel: 'settings', open: true, page })
      }
  }

  // Panels: open / close
  for (const id of Object.keys(NAMES) as PanelId[]) {
    const name = NAMES[id]
    if (new RegExp(`^${OPEN}(?:the |my )?${name}${SUFFIX}$`, 'i').test(t))
      return {
        label: `open ${PANELS[id].name}`,
        run: () => runUiAction({ t: 'panel', panel: id, open: true })
      }
    if (new RegExp(`^${CLOSE}(?:the |my )?${name}${SUFFIX}$`, 'i').test(t))
      return {
        label: `close ${PANELS[id].name}`,
        run: () => runUiAction({ t: 'panel', panel: id, open: false })
      }
  }

  // Pages
  if (
    /^(切到|切換到|換到)?下一(個)?(頁面|頁|分頁)$|^(go to |switch to )?next (page|tab)$/i.test(t) ||
    /^下一頁$/.test(tt)
  )
    return pageIntent('next')
  if (
    /^(切到|切換到|換到)?上一(個)?(頁面|頁|分頁)$|^(go to |switch to )?(previous|last) (page|tab)$/i.test(
      t
    )
  )
    return pageIntent('previous')
  m = /^(?:切到|切換到|換到|switch to|go to) ?(.+?)(?:頁面|頁|分頁| page| tab)?$/i.exec(t)
  if (m && resolvePage(st.tabs, st.activeTab, m[1])) return pageIntent(m[1])

  // Pet / talk mode
  if (new RegExp(`^(?:${OPEN}|啟動|start) ?(?:桌寵|pet)(?:模式| mode)?$`, 'i').test(t))
    return { label: 'pet mode on', run: () => runUiAction({ t: 'pet', open: true }) }
  if (new RegExp(`^(?:${CLOSE}|結束|exit) ?(?:桌寵|pet)(?:模式| mode)?$`, 'i').test(t))
    return { label: 'pet mode off', run: () => runUiAction({ t: 'pet', open: false }) }
  if (/^(關閉|結束|停止|關掉|stop|end|exit|turn off) ?(對話模式|talk mode|talk)$/i.test(t))
    return { label: 'talk mode off', run: () => runUiAction({ t: 'talk', on: false }) }

  // Stop what the page is doing
  if (
    /^(停止工作|停下來|先停|別做了|不要做了|取消工作|stop working|stop it|stop that|cancel that|hold on|stop)$/i.test(
      t
    )
  )
    return { label: 'stop work', run: () => runUiAction({ t: 'interrupt' }) }

  return volumeIntent(t)
}

function pageIntent(to: string): Intent | null {
  const st = useStore.getState()
  const id = resolvePage(st.tabs, st.activeTab, to)
  if (!id) return null
  const name = st.tabs.find((x) => x.id === id)?.name ?? to
  return { label: `page → ${name}`, run: () => runUiAction({ t: 'page', id }) }
}

/** Run an intent the way a spoken command does: a cue sound, then the action */
export function runIntent(i: Intent): void {
  play('objective')
  i.run()
}

// Test hook: lets a driven app try utterances without a microphone
;(window as unknown as { __appIntent?: typeof appIntent }).__appIntent = appIntent
