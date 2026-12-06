import { runUiAction } from '../hud/uiActions'
import { useEffect } from 'react'
import { useTheme } from '../theme'
import { logOf, useStore } from './store'

/**
 * Subscribe the store to the main process (Claude and avatar events, settings, services) and
 * load the initial state. Used by every window: the full app and the pet.
 */
export function useBridge(): void {
  useTheme()
  useEffect(() => {
    const s = useStore.getState()
    const offs = [
      window.api.onClaudeEvent(s.applyClaude),
      window.api.onAvatarEvent(s.applyAvatar),
      window.api.onSettingsChanged(s.setSettings),
      window.api.onCharacterChanged(s.bumpCharacter),
      window.api.onServices(s.setServices),
      window.api.onTabsChanged(s.setTabs),
      window.api.onTimers(s.setTimers),
      window.api.onMusic(s.setMusic),
      window.api.onScenes(s.setSplatScenes),
      window.api.onBond(s.setBond),
      window.api.onTodos(s.setTodos),
      window.api.onUiAction(runUiAction),
      window.api.onNotice((n) =>
        s.pushToast({
          label: n.label,
          detail: n.detail,
          tone: n.tone,
          ...(n.action
            ? {
                action: {
                  label: n.action.label,
                  run: () => {
                    const a = n.action
                    if (!a) return
                    const done =
                      a.kind === 'engine'
                        ? window.api.setEngine(a.value, a.page)
                        : window.api.setChatSource(a.value, a.page)
                    void done.catch(() => undefined)
                  }
                }
              }
            : {})
        })
      ),
      window.api.onBudget(({ over, what }) =>
        s.pushToast({
          label: over ? 'BUDGET EXCEEDED' : 'BUDGET WARNING',
          detail: what,
          tone: over ? 'alert' : 'warn',
          action: {
            label: 'Switch to Sonnet',
            run: () => void window.api.setModel('sonnet')
          }
        })
      )
    ]
    // Tabs restored at launch may have replayed their transcripts before this window listened.
    window.api.tabsList().then(async (t) => {
      s.setTabs(t)
      for (const tab of t.tabs) {
        if (!tab.started || logOf(useStore.getState(), tab.id).items.length) continue
        const history = await window.api.tabsHistory(tab.id)
        if (history) useStore.getState().applyClaude(history, tab.id)
      }
    })
    window.api.servicesStatus().then(s.setServices)
    window.api.timersList().then(s.setTimers)
    window.api.todosList().then(s.setTodos)
    window.api.musicState().then(s.setMusic)
    window.api.scenesList().then(s.setSplatScenes)
    window.api.bondGet().then(s.setBond)
    window.api.getDefaultCwd().then(s.setCwd)
    // The CLI starts with the app, so capabilities may have arrived before we subscribed.
    window.api.getCapabilities().then((c) => c && s.applyClaude({ t: 'capabilities', ...c }))
    window.api.getLimits().then((l) => s.applyClaude({ t: 'limits', ...l }))
    window.api.getSettings().then((settings) => {
      s.setSettings(settings)
      s.setMode(settings.claude.defaultPermissionMode)
    })
    return () => offs.forEach((off) => off())
  }, [])
}
