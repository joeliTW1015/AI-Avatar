import { useEffect, useState } from 'react'
import { Stage } from './stage/Stage'
import { Meters, Objective, StatusReadout, Subtitle, Toasts } from './hud/StageHud'
import { NavBar } from './hud/NavBar'
import { GitPanel } from './hud/GitPanel'
import { ExtensionsPanel } from './hud/ExtensionsPanel'
import { SessionBar } from './hud/SessionBar'
import { LogPanel } from './hud/LogPanel'
import { InputBar } from './hud/InputBar'
import { PermissionDial } from './hud/PermissionDial'
import { SettingsPanel } from './hud/SettingsPanel'
import { SessionsPanel } from './hud/SessionsPanel'
import { useStore } from './store/store'

function App(): React.JSX.Element {
  const [name, setName] = useState('')
  const characterRev = useStore((s) => s.characterRev)

  useEffect(() => {
    const s = useStore.getState()
    const offClaude = window.api.onClaudeEvent(s.applyClaude)
    const offAvatar = window.api.onAvatarEvent(s.applyAvatar)
    const offSettings = window.api.onSettingsChanged(s.setSettings)
    const offCharacter = window.api.onCharacterChanged(s.bumpCharacter)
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
      } else if (
        e.key === 'Escape' &&
        st.busy &&
        !st.permissions.length &&
        !st.settingsOpen &&
        !st.sessionsOpen &&
        !st.gitOpen &&
        !st.extensionsOpen
      ) {
        e.preventDefault()
        void window.api.interrupt()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      offClaude()
      offAvatar()
      offSettings()
      offCharacter()
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  useEffect(() => {
    window.api.getCharacter().then((c) => setName(c.name))
  }, [characterRev])

  return (
    <div className="app">
      <section className="stage" aria-label="角色">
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
      <section className="panel" aria-label="工作紀錄">
        <SessionBar />
        <LogPanel />
        <InputBar />
      </section>
      <PermissionDial />
      <SettingsPanel />
      <SessionsPanel />
      <GitPanel />
      <ExtensionsPanel />
    </div>
  )
}

export default App
