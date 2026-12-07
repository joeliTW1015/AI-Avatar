import { useEffect } from 'react'
import { logOf, useStore } from './store'

const EVERY_MS = 4000

/**
 * The LED and tab dots go amber while a page's log says busy. If the renderer ever drifts from
 * main's real working state in either direction (a lost busy event, a restart, or a late Remote
 * Control echo), two consecutive checks against main settle it.
 */
export function useBusyWatchdog(): void {
  useEffect(() => {
    const drift = new Map<string, { want: boolean; n: number }>()
    const timer = setInterval(async () => {
      if (!useStore.getState().tabs.length) return drift.clear()
      const { tabs } = await window.api.tabsList()
      const s = useStore.getState()
      const live = new Set(tabs.map((t) => t.id))
      for (const id of drift.keys()) if (!live.has(id)) drift.delete(id)
      for (const t of tabs) {
        const working = !!t.working
        const busy = logOf(s, t.id).busy
        if (busy === working) {
          drift.delete(t.id)
          continue
        }
        const prev = drift.get(t.id)
        const n = prev && prev.want === working ? prev.n + 1 : 1
        if (n >= 2) {
          drift.delete(t.id)
          s.applyClaude({ t: 'busy', busy: working }, t.id)
        } else {
          drift.set(t.id, { want: working, n })
        }
      }
    }, EVERY_MS)
    return () => clearInterval(timer)
  }, [])
}
