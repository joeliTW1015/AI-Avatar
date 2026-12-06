/** The settings pages (sidebar groups): used by the Settings panel and by Chloe's app tools. */

export type SettingsPage =
  | 'profile'
  | 'memory'
  | 'voiceref'
  | 'lines'
  | 'speaking'
  | 'dictation'
  | 'talk'
  | 'services'
  | 'volume'
  | 'alarm'
  | 'appearance'
  | 'background'
  | 'library'
  | 'avatar'
  | 'cyberlife'
  | 'pet'
  | 'gamepad'
  | 'claude'
  | 'chatstudy'
  | 'narrator'
  | 'prompt'
  | 'notify'
  | 'budget'

export interface PageDef {
  id: SettingsPage
  label: string
  /** One line saying what is on it (zh) */
  hint: string
  /** Extra words the search matches */
  keys: string
}

export interface GroupDef {
  id: string
  label: string
  zh: string
  pages: PageDef[]
}

export const GROUPS: GroupDef[] = [
  {
    id: 'character',
    label: 'Character',
    zh: '角色',
    pages: [
      {
        id: 'profile',
        label: 'Profile',
        hint: '角色、名字、個性',
        keys: 'persona 切換角色 character name'
      },
      {
        id: 'memory',
        label: 'Memory & bond',
        hint: '角色記得的事、關係與不穩定度',
        keys: '記憶 memory bond relationship instability 忘記'
      },
      {
        id: 'voiceref',
        label: 'Voice clone',
        hint: '聲線的參考音檔',
        keys: '參考音 reference gpt-sovits 候選 試聽 clone'
      },
      {
        id: 'lines',
        label: 'Canned lines',
        hint: '不經過 AI 的固定短句',
        keys: '罐頭台詞 ack welcome idle interrupt 歡迎'
      }
    ]
  },
  {
    id: 'speech',
    label: 'Speech',
    zh: '語音',
    pages: [
      {
        id: 'speaking',
        label: 'Speaking',
        hint: '語言、字幕、語速（對話模式可單獨設定）、串流',
        keys: 'tts 說話 字幕 subtitle 語速 speed 對話 chat 串流 streaming 位址 endpoint'
      },
      {
        id: 'dictation',
        label: 'Dictation',
        hint: '語音輸入（麥克風）',
        keys: 'stt 麥克風 辨識 whisper ctrl+m 潤飾 自動送出'
      },
      {
        id: 'talk',
        label: 'Talk mode',
        hint: '連續對話、插話、語音批准',
        keys: '對話模式 barge 插話 停頓 語音批准'
      },
      {
        id: 'services',
        label: 'Services',
        hint: 'TTS / STT 服務與小模型（Gemini / 備援）',
        keys: '服務 自動啟動 start stop vram 啟動 llm gemini opencode fallback 備援 小模型'
      }
    ]
  },
  {
    id: 'sound',
    label: 'Sound',
    zh: '聲音',
    pages: [
      {
        id: 'volume',
        label: 'Volume',
        hint: '語音、音樂、介面音效的音量',
        keys: '音量 音樂 duck 降低 介面音效 sfx 靜音'
      },
      {
        id: 'alarm',
        label: 'Reminder alarm',
        hint: '提醒鈴聲與音量',
        keys: '鬧鐘 鈴聲 提醒 timer reminder ringtone 響鈴'
      }
    ]
  },
  {
    id: 'display',
    label: 'Display',
    zh: '畫面',
    pages: [
      {
        id: 'appearance',
        label: 'Appearance',
        hint: '深色／淺色主題、毛玻璃',
        keys: '外觀 主題 theme 深色 淺色 dark light mode 夜間 跟隨系統 毛玻璃 glass 透明 blur'
      },
      {
        id: 'background',
        label: 'Background',
        hint: '舞台背景場景',
        keys: '場景 scene 背景 咖啡廳 森林 顏色 3D scan splat 3DGS 高斯潑濺 掃描'
      },
      {
        id: 'library',
        label: 'Music library',
        hint: '音樂資料夾與播放',
        keys: '音樂庫 music 資料夾 播放 隨機'
      },
      {
        id: 'avatar',
        label: 'Avatar',
        hint: '嘴型、顯示模型、視線',
        keys: '3d 模型 lip sync 嘴型 視線 游標 看'
      },
      {
        id: 'cyberlife',
        label: 'CyberLife',
        hint: '開機畫面與音效、章節卡、▲▼ 提示',
        keys: 'boot 開機 關機 音效 sound 章節 chapter 關係 提示 notices dbh'
      },
      {
        id: 'gamepad',
        label: 'Controller',
        hint: '遊戲手把：按鍵配置、震動',
        keys: '手把 控制器 controller gamepad joystick xbox 8bitdo 震動 rumble 按鍵 綁定'
      },
      {
        id: 'pet',
        label: 'Pet mode',
        hint: '桌寵大小與說明',
        keys: '桌寵 pet 視窗 置頂 sticky ctrl+p'
      }
    ]
  },
  {
    id: 'claude',
    label: 'AI & Agents',
    zh: '模型與代理',
    pages: [
      {
        id: 'claude',
        label: 'Coding agents',
        hint: '預設引擎（Antigravity / OpenCode / OMP / Claude）、權限模式、資料夾',
        keys: 'work agents engine 引擎 antigravity agy opencode omp claude model 模型 權限 permission 資料夾 cwd system prompt retired 停用'
      },
      {
        id: 'chatstudy',
        label: 'Chat & Study',
        hint: '對話來源（Gemini / 本地模型 / Claude）、模型與 effort',
        keys: 'chat study 對話 研讀 source gemini local 本地模型 effort haiku'
      },
      {
        id: 'narrator',
        label: 'Narrator',
        hint: '旁白開關、長度、什麼時候說話',
        keys: '旁白 narrator 工具播報 閒置 主動說話 長度'
      },
      {
        id: 'prompt',
        label: 'Narrator prompt',
        hint: '旁白的 prompt 模板',
        keys: 'prompt 模板 template placeholder 還原'
      },
      {
        id: 'notify',
        label: 'Notifications',
        hint: '視窗在背景時的通知',
        keys: '通知 notification 批准 完成'
      },
      {
        id: 'budget',
        label: 'Budget',
        hint: '用量與費用提醒（Antigravity / Claude）',
        keys: '預算 費用 usd 用量 limit 5 小時 週 昂貴 配額 antigravity'
      }
    ]
  }
]

export const ALL_PAGES = GROUPS.flatMap((g) => g.pages.map((p) => ({ ...p, group: g })))

export const isSettingsPage = (v: string | null | undefined): v is SettingsPage =>
  ALL_PAGES.some((p) => p.id === v)

/** The page a spoken or typed description points at ("alarm", "鈴聲", "字幕"); null when unclear */
export function findSettingsPage(query: string): SettingsPage | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  const exact = ALL_PAGES.find((p) => p.id === q || p.label.toLowerCase() === q)
  if (exact) return exact.id
  const hit = ALL_PAGES.find((p) =>
    `${p.label} ${p.hint} ${p.keys} ${p.group.label} ${p.group.zh}`.toLowerCase().includes(q)
  )
  return hit?.id ?? null
}
