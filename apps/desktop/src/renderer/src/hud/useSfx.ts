import { useEffect } from 'react'
import { useStore } from '../store/store'
import { configureAlarm, configureSfx, play, preloadClips, type Sfx } from './sfx'

const OVERLAYS = ['settingsOpen', 'sessionsOpen', 'gitOpen', 'extensionsOpen', 'usageOpen'] as const
/** Things that tick when the pointer passes over them, like the game's menu items */
const HOVERABLE =
  '.nav-link, .nav-primary, .tab, .tab-new, .dial-option, .modes button, .palette-item, .session-open, .btn'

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
  useEffect(() => {
    if (!cfg) return
    configureSfx(cfg)
    preloadClips()
  }, [cfg])
  useEffect(() => {
    if (alarm) configureAlarm(alarm)
  }, [alarm])

  useEffect(() => {
    const offStore = useStore.subscribe((s, prev) => {
      if (s.toasts.length && s.toasts.at(-1) !== prev.toasts.at(-1)) {
        const t = s.toasts.at(-1)!
        if (!prev.toasts.some((p) => p.id === t.id)) play(toastSound(t.label, t.tone))
      }
      if (s.permissions.length > prev.permissions.length) play('alert')
      for (const k of OVERLAYS) if (s[k] !== prev[k]) play(s[k] ? 'open' : 'close')
      if (s.rewindItem !== prev.rewindItem) play(s.rewindItem ? 'open' : 'close')
      if (s.activeTab !== prev.activeTab && prev.activeTab) play('tab')
      if ((s.talk === 'off') !== (prev.talk === 'off'))
        play(s.talk === 'off' ? 'unlisten' : 'listen')
      if ((s.listening === 'recording') !== (prev.listening === 'recording'))
        play(s.listening === 'recording' ? 'listen' : 'unlisten')
    })
    let hovered: Element | null = null
    const onOver = (e: PointerEvent): void => {
      const el = (e.target as Element | null)?.closest?.(HOVERABLE) ?? null
      if (el !== hovered) {
        hovered = el
        if (el && !(el as HTMLButtonElement).disabled) play('hover')
      }
    }
    const onClick = (e: MouseEvent): void => {
      const el = (e.target as Element | null)?.closest?.('button, [role="tab"], select')
      if (el && !(el as HTMLButtonElement).disabled) play('click')
    }
    window.addEventListener('pointerover', onOver)
    window.addEventListener('click', onClick, true)
    return () => {
      offStore()
      window.removeEventListener('pointerover', onOver)
      window.removeEventListener('click', onClick, true)
    }
  }, [])
}
