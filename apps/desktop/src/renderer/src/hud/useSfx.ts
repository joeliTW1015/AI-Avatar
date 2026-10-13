import { useEffect } from 'react'
import { useStore } from '../store/store'
import { configureAlarm, configureSfx, play, preloadClips, type Sfx } from './sfx'

const OVERLAYS = [
  'settingsOpen',
  'sessionsOpen',
  'gitOpen',
  'extensionsOpen',
  'usageOpen',
  'timersOpen',
  'newPageOpen',
  'todosOpen'
] as const
/** Things that tick when the pointer passes over them, like the game's menu items */
const HOVERABLE = 'button, [role="tab"], [role="option"], select, .meter[data-clickable="1"]'
/**
 * Controls that stay silent on hover: small buttons inside a row that already ticked (the row
 * keeps the hover), and rows in the log, which the pointer crosses all the time while reading.
 */
const QUIET_HOVER =
  '.tab-close, .file-tab-x, .palette-pin, .reader-side-x, .attachment-remove, .md-copy, .tool-head, .entry-rewind'
/** Clickables that act on press and are often gone by the release, so no click event reaches them */
const PRESSABLE = '.palette-item'

function hoverTarget(start: Element | null): Element | null {
  let el = start?.closest?.(HOVERABLE) ?? null
  while (el?.matches(QUIET_HOVER)) el = el.parentElement?.closest(HOVERABLE) ?? null
  return el
}

function toastSound(label: string, tone: string): Sfx {
  if (label === 'OBJECTIVE UPDATED') return 'objective'
  if (label === 'TASK COMPLETE') return 'complete'
  if (tone === 'alert') return 'alert'
  if (tone === 'warn') return 'warn'
  return 'info'
}

/** Interface sounds for a window: store changes and pointer/clicks on controls. */
export function useSfx(): void {
  const cfg = useStore((s) => s.settings?.ui.sfx)
  const alarm = useStore((s) => s.settings?.ui.alarm)
  const muted = useStore((s) => s.settings?.ui.muteAll ?? false)
  useEffect(() => {
    if (!cfg) return
    configureSfx({ ...cfg, enabled: cfg.enabled && !muted })
    preloadClips()
  }, [cfg, muted])
  useEffect(() => {
    if (alarm) configureAlarm(alarm)
  }, [alarm])

  useEffect(() => {
    const offStore = useStore.subscribe((s, prev) => {
      if (s.toasts.length && s.toasts.at(-1) !== prev.toasts.at(-1)) {
        const t = s.toasts.at(-1)!
        if (!prev.toasts.some((p) => p.id === t.id)) play(toastSound(t.label, t.tone))
      }
      if (s.permissions.length > prev.permissions.length) {
        const tool = s.permissions.at(-1)?.toolName
        play(tool === 'ExitPlanMode' ? 'objective' : tool === 'AskUserQuestion' ? 'info' : 'alert')
      }
      // Cards arriving on the stage
      if ((s.briefing && !prev.briefing) || (s.question && !prev.question)) play('card')
      if (s.chapter && s.chapter !== prev.chapter) play('card')
      // The briefing's weather and news finished loading
      if (prev.briefingFeed === 'loading' && typeof s.briefingFeed === 'object') play('complete')
      // A message sent (the active page's newest item is the user's and is new)
      const last = s.items.at(-1)
      if (
        last?.kind === 'user' &&
        last.id !== prev.items.at(-1)?.id &&
        s.activeTab === prev.activeTab
      )
        play('send')
      // The answer is in
      if (prev.busy && !s.busy && s.activeTab === prev.activeTab && s.errorFlashUntil <= Date.now())
        play('done')
      // The stage background changes
      if (prev.settings && s.settings && s.settings.ui.scene !== prev.settings.ui.scene)
        play('scan')
      // A reminder rings: the alarm itself plays; stopping it has its own sound
      if (prev.alarmHere && !s.alarmHere) play('stop')
      for (const k of OVERLAYS) if (s[k] !== prev[k]) play(s[k] ? 'open' : 'close')
      if (s.rewindItem !== prev.rewindItem) play(s.rewindItem ? 'open' : 'close')
      if (s.activeTab !== prev.activeTab && prev.activeTab) play('tab')
      if ((s.talk === 'off') !== (prev.talk === 'off'))
        play(s.talk === 'off' ? 'unlisten' : 'listen')
      if ((s.listening === 'recording') !== (prev.listening === 'recording'))
        play(s.listening === 'recording' ? 'listen' : 'unlisten')
      if ((s.wake === 'recording') !== (prev.wake === 'recording'))
        play(s.wake === 'recording' ? 'listen' : 'unlisten')
    })
    let hovered: Element | null = null
    const onOver = (e: PointerEvent): void => {
      const el = hoverTarget(e.target as Element | null)
      if (el !== hovered) {
        hovered = el
        if (el && !(el as HTMLButtonElement).disabled) play('hover')
      }
    }
    const onPress = (e: PointerEvent): void => {
      if (e.button === 0 && (e.target as Element | null)?.closest?.(PRESSABLE)) play('click')
    }
    // Switches and sliders: their own sounds (a slider on release)
    const onChange = (e: Event): void => {
      const el = e.target as HTMLInputElement | null
      if (!el || el.tagName !== 'INPUT') return
      if (el.type === 'range') play('slide')
      else if (el.type === 'checkbox' && el.closest('.toggle')) play('toggle')
    }
    const onClick = (e: MouseEvent): void => {
      const el = (e.target as Element | null)?.closest?.(
        'button, [role="tab"], [role="option"], select, .meter[data-clickable="1"], a[href]'
      )
      if (el && !el.matches(PRESSABLE) && !(el as HTMLButtonElement).disabled) play('click')
    }
    window.addEventListener('pointerover', onOver)
    window.addEventListener('pointerdown', onPress, true)
    window.addEventListener('click', onClick, true)
    window.addEventListener('change', onChange, true)
    return () => {
      offStore()
      window.removeEventListener('pointerover', onOver)
      window.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('change', onChange, true)
    }
  }, [])
}
