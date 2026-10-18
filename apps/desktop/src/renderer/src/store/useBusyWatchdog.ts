import { useEffect } from 'react'
import { anyBusy, logOf, useStore } from './store'

const EVERY_MS = 4000

/**
 * The LED and tab dots go amber while a page's log says busy. If that ever outlives the turn (a
 * busy event lost on a restart or a late Remote Control echo), main's own state settles it: a
 * page main reports idle on two checks in a row is set idle here too.
 */
export function useBusyWatchdog(): void {
  useEffect(() => {
    const misses = new Map<string, number>()
    const timer = setInterval(async () => {
      if (!anyBusy(useStore.getState())) return misses.clear()
      const { tabs } = await window.api.tabsList()
      const s = useStore.getState()
      for (const t of tabs) {
        if (!logOf(s, t.id).busy || t.working) {
          misses.delete(t.id)
          continue
        }
        const n = (misses.get(t.id) ?? 0) + 1
        misses.set(t.id, n)
        if (n >= 2) {
          misses.delete(t.id)
          s.applyClaude({ t: 'busy', busy: false }, t.id)
        }
      }
    }, EVERY_MS)
    return () => clearInterval(timer)
  }, [])
}
