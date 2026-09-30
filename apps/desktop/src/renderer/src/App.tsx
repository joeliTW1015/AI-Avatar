import { useEffect, useState } from 'react'
import { Stage } from './stage/Stage'
import { Meters, Objective, StatusReadout, Subtitle, Toasts } from './hud/StageHud'
import { NavBar } from './hud/NavBar'
import { GitPanel } from './hud/GitPanel'
import { ExtensionsPanel } from './hud/ExtensionsPanel'
import { UsagePanel } from './hud/UsagePanel'
import { SessionBar } from './hud/SessionBar'
import { LogPanel } from './hud/LogPanel'
import { InputBar } from './hud/InputBar'
import { PermissionDial } from './hud/PermissionDial'
import { PlanReview } from './hud/PlanReview'
import { SettingsPanel } from './hud/SettingsPanel'
import { SessionsPanel } from './hud/SessionsPanel'
import { switchView, useStore } from './store/store'

function App(): React.JSX.Element {
  const [name, setName] = useState('')
  const characterRev = useStore((s) => s.characterRev)

  useEffect(() => {
    const s = useStore.getState()
    const offClaude = window.api.onClaudeEvent(s.applyClaude)
    const offAvatar = window.api.onAvatarEvent(s.applyAvatar)
    const offSettings = window.api.onSettingsChanged(s.setSettings)
    const offCharacter = window.api.onCharacterChanged(s.bumpCharacter)
    const offServices = window.api.onServices(s.setServices)
    window.api.servicesStatus().then(s.setServices)
    window.api.getDefaultCwd().then(s.setCwd)
    // The CLI starts with the app, so capabilities may have arrived before we subscribed.
    window.api.getCapabilities().then((c) => c && s.applyClaude({ t: 'capabilities', ...c }))
    window.api.getLimits().then((l) => s.applyClaude({ t: 'limits', ...l }))
    window.api.getSettings().then((settings) => {
      s.setSettings(settings)
      s.setMode(settings.claude.defaultPermissionMode)
    })

    const onKey = (e: KeyboardEvent): void => {
      const st = useStore.getState()
      if (e.key === ',' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        st.setSettingsOpen(!st.settingsOpen)
      } else if (e.key.toLowerCase() === 'o' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        st.setSessionsOpen(!st.sessionsOpen)
      } else if (e.key.toLowerCase() === 'g' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        st.setGitOpen(!st.gitOpen)
      } else if (e.key.toLowerCase() === 'e' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        st.setExtensionsOpen(!st.extensionsOpen)
      } else if (e.key.toLowerCase() === 'j' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        switchView(st.view === 'work' ? 'chat' : 'work')
      } else if (e.key.toLowerCase() === 'u' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        st.setUsageOpen(!st.usageOpen)
      } else if (
        e.key === 'Escape' &&
        st.busy &&
        !st.permissions.length &&
        !st.settingsOpen &&
        !st.sessionsOpen &&
        !st.gitOpen &&
        !st.extensionsOpen &&
        !st.usageOpen
      ) {
        e.preventDefault()
        void window.api.interrupt(st.view)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      offClaude()
      offAvatar()
      offSettings()
      offCharacter()
      offServices()
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  useEffect(() => {
    window.api.getCharacter().then((c) => setName(c.name))
  }, [characterRev])

  return (
    <div className="app">
      <section className="stage" aria-label="Avatar">
        <Stage key={characterRev} />
        <NavBar />
        <div className="stage-right">
          <Objective />
          <Toasts />
        </div>
        <Subtitle name={name} />
        <div className="stage-strip">
          <StatusReadout />
          <Meters />
        </div>
      </section>
      <section className="panel" aria-label="Log">
        <SessionBar />
        <LogPanel />
        <InputBar />
      </section>
      <PermissionDial />
      <PlanReview />
      <SettingsPanel />
      <SessionsPanel />
      <GitPanel />
      <ExtensionsPanel />
      <UsagePanel />
    </div>
  )
}

export default App
