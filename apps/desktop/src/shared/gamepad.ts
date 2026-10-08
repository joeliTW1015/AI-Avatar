/**
 * Game controller support: the actions a button can be bound to, the standard (Xbox-layout)
 * buttons and the default bindings. Navigation (D-pad, left stick) and scrolling / the camera
 * (right stick) are fixed; everything here can be rebound in Settings → Controller.
 */

export type PadAction =
  | 'confirm'
  | 'back'
  | 'mic'
  | 'sessions'
  | 'prevPage'
  | 'nextPage'
  | 'zoomOut'
  | 'zoomIn'
  | 'music'
  | 'menu'
  | 'focusInput'
  | 'resetCamera'

export const PAD_ACTIONS: { id: PadAction; label: string; hint: string }[] = [
  { id: 'confirm', label: '確認', hint: '點擊焦點所在的按鈕；權限轉盤選定' },
  { id: 'back', label: '返回', hint: 'Esc：關閉面板、離開輸入框、忙碌時中斷' },
  { id: 'mic', label: '麥克風', hint: '語音輸入（Ctrl+M）' },
  { id: 'sessions', label: 'Sessions', hint: '開關對話列表' },
  { id: 'prevPage', label: '上一頁', hint: '切到上一個 page' },
  { id: 'nextPage', label: '下一頁', hint: '切到下一個 page' },
  { id: 'zoomOut', label: '縮小／拉遠', hint: 'Study：縮小檔案；舞台：鏡頭拉遠（按住）' },
  { id: 'zoomIn', label: '放大／推近', hint: 'Study：放大檔案；舞台：鏡頭推近（按住）' },
  { id: 'music', label: '音樂', hint: '播放／暫停' },
  { id: 'menu', label: '設定／送出', hint: '計畫審核、問題：送出；輸入框：送出；否則開關設定' },
  { id: 'focusInput', label: '聊天輸入框', hint: '把焦點移到輸入框' },
  { id: 'resetCamera', label: '鏡頭重設', hint: '鏡頭回到預設構圖' }
]

/** Standard-mapping buttons (W3C Gamepad "standard" layout, Xbox names) */
export const PAD_BUTTONS: { index: number; name: string }[] = [
  { index: 0, name: 'A' },
  { index: 1, name: 'B' },
  { index: 2, name: 'X' },
  { index: 3, name: 'Y' },
  { index: 4, name: 'LB' },
  { index: 5, name: 'RB' },
  { index: 6, name: 'LT' },
  { index: 7, name: 'RT' },
  { index: 8, name: 'View' },
  { index: 9, name: 'Menu' },
  { index: 10, name: 'L3' },
  { index: 11, name: 'R3' },
  { index: 12, name: 'Up' },
  { index: 13, name: 'Down' },
  { index: 14, name: 'Left' },
  { index: 15, name: 'Right' },
  { index: 16, name: 'Home' }
]

/** Buttons an action may be bound to (the D-pad stays for navigation) */
export const BINDABLE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 16]

export const DEFAULT_BINDINGS: Record<PadAction, number> = {
  confirm: 0,
  back: 1,
  mic: 2,
  sessions: 3,
  prevPage: 4,
  nextPage: 5,
  zoomOut: 6,
  zoomIn: 7,
  music: 8,
  menu: 9,
  focusInput: 10,
  resetCamera: 11
}

/** Nintendo layout: confirm on the right face button, back on the bottom one */
export const NINTENDO_BINDINGS: Record<PadAction, number> = {
  ...DEFAULT_BINDINGS,
  confirm: 1,
  back: 0,
  mic: 3,
  sessions: 2
}

export const buttonName = (i: number): string =>
  PAD_BUTTONS.find((b) => b.index === i)?.name ?? `#${i}`
