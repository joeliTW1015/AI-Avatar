import { logOf, useStore } from '../store/store'

const errText = (err: unknown): string =>
  String((err as Error)?.message ?? err).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

/** Open a new tab: in a picked folder, or (`same`) in the active tab's folder. */
export async function newTab(same = false): Promise<void> {
  const dir = same ? undefined : await window.api.pickDirectory()
  if (!same && !dir) return
  try {
    await window.api.tabsNew(dir ?? undefined)
  } catch (err) {
    useStore.getState().pushToast({ label: 'NEW TAB', detail: errText(err), tone: 'warn' })
  }
}

/** Close a tab, asking first when its task is still running. */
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
