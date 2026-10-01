import { logOf, useStore } from '../store/store'

/** An IPC error without Electron's "Error invoking remote method" prefix */
export const errText = (err: unknown): string =>
  String((err as Error)?.message ?? err).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

/** Close a page (the session stays; reopen it from Sessions), asking first while it works. */
export async function closeTab(id: string): Promise<void> {
  const s = useStore.getState()
  const tab = s.tabs.find((t) => t.id === id)
  if (
    logOf(s, id).busy &&
    !window.confirm(`Stop the running task in ${tab?.name ?? 'this tab'} and close it?`)
  )
    return
  await window.api.tabsClose(id)
}
