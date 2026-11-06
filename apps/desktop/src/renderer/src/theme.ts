import { useEffect, useSyncExternalStore } from 'react'
import { useStore } from './store/store'

/* The interface theme: light or dark (Tokyo Night), or whatever the desktop uses. Main sets
   nativeTheme.themeSource from the setting and reports the result, so this window, the pet and
   Chromium's own controls agree. (prefers-color-scheme is only the first guess: test drivers
   emulate it.) */

let dark = window.matchMedia('(prefers-color-scheme: dark)').matches
const listeners = new Set<() => void>()
const setDark = (v: boolean): void => {
  if (v === dark) return
  dark = v
  listeners.forEach((f) => f())
}
void window.api.themeDark().then(setDark)
window.api.onThemeDark(setDark)

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** The app is dark right now */
export function useDarkTheme(): boolean {
  return useSyncExternalStore(subscribe, () => dark)
}

/** Puts the theme and the glass switch on <html> (`data-theme`, `data-glass`) for the CSS */
export function useTheme(): void {
  const isDark = useDarkTheme()
  const glass = useStore((s) => s.settings?.ui.glass ?? true)
  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = isDark ? 'dark' : 'light'
    root.dataset.glass = glass ? '1' : '0'
  }, [isDark, glass])
}
