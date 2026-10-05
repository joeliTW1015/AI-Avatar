import type { UiAction } from '../../../shared/appControl'
import { switchTab, useStore } from '../store/store'
import { talkOn, toggleTalk } from '../voice/talk'

/** Carry out an interface action (a spoken command here, or Chloe's app tools through main). */
export function runUiAction(a: UiAction): void {
  const st = useStore.getState()
  switch (a.t) {
    case 'panel':
      switch (a.panel) {
        case 'settings':
          if (a.open && a.page) st.openSettingsPage(a.page)
          else st.setSettingsOpen(a.open)
          break
        case 'sessions':
          st.setSessionsOpen(a.open)
          break
        case 'git':
          st.setGitOpen(a.open)
          break
        case 'usage':
          st.setUsageOpen(a.open)
          break
        case 'extensions':
          st.setExtensionsOpen(a.open)
          break
        case 'timers':
          st.setTimersOpen(a.open)
          break
        case 'todos':
          st.setTodosOpen(a.open)
          break
        case 'newpage':
          st.setNewPageOpen(a.open)
          break
      }
      break
    case 'page':
      switchTab(a.id)
      break
    case 'pet':
      void window.api.togglePet(a.open)
      break
    case 'talk':
      if (a.on !== talkOn()) toggleTalk()
      break
    case 'interrupt':
      void window.api.interrupt(st.activeTab || undefined)
      break
  }
}
