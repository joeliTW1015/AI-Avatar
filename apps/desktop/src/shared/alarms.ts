/** Reminder alarm sounds: synthesized ones always work; the files come from
 *  services/sfx/import-alarms.sh (characters/_shared/sfx/alarm-<id>.ogg, personal use). */
export interface AlarmSoundInfo {
  id: string
  name: string
  zh: string
  /** Played from a file (hidden when the file isn't there) */
  file?: boolean
}

export const ALARM_SOUNDS: AlarmSoundInfo[] = [
  { id: 'chime', name: 'Glass chime', zh: '玻璃鈴（預設）' },
  { id: 'digital', name: 'Digital', zh: '數位電子鬧鐘' },
  { id: 'bell', name: 'Bell', zh: '傳統鈴鐺' },
  { id: 'arpeggio', name: 'Arpeggio', zh: '輕柔琶音' },
  { id: 'scanner', name: 'Scanner', zh: '科幻掃描' },
  { id: 'klaxon', name: 'Klaxon', zh: '急促警報（雙音）' },
  { id: 'ringtone', name: 'Ringtone', zh: '手機鈴聲', file: true },
  { id: 'phone', name: 'Phone', zh: '電話鈴聲', file: true },
  { id: 'rapid', name: 'Rapid', zh: '快速提示音', file: true }
]

export const DEFAULT_ALARM_SOUND = 'chime'
