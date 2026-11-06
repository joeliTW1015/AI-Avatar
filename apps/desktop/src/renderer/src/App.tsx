import { useEffect, useState } from 'react'
import { Stage } from './stage/Stage'
import { PanelResizer } from './hud/PanelResizer'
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
import { AskQuestion } from './hud/AskQuestion'
import { RewindDialog } from './hud/RewindDialog'
import { SettingsPanel } from './hud/SettingsPanel'
import { SessionsPanel } from './hud/SessionsPanel'
import { activePage, switchTab, useStore } from './store/store'
import { TabStrip } from './hud/TabStrip'
import { TalkIndicator } from './hud/TalkIndicator'
import { closeTab } from './hud/tabs'
import { NewPageDialog, NoPage } from './hud/NewPageDialog'
import { StudyReader } from './study/StudyReader'
import { TimerPanel } from './hud/TimerPanel'
import { TodoDock } from './hud/TodoDock'
import { TimerChip } from './hud/TimerChip'
import { AlarmCard } from './hud/AlarmCard'
import { MusicBar } from './hud/MusicBar'
import { BootScreen, ShutdownOverlay } from './hud/BootScreen'
import { DbhNotices } from './hud/DbhNotices'
import { DbhFx } from './hud/DbhFx'
import { SceneAdjust } from './hud/SceneAdjust'
import { BriefingCard, ChapterCard, QuestionCard } from './hud/DbhCards'
import { isDarkScene } from '../../shared/scenes'
import { MusicPlayer } from './hud/MusicPlayer'
import { startTalk, stopTalk, toggleTalk } from './voice/talk'
import { useBridge } from './store/bridge'
import { useSfx } from './hud/useSfx'
import { useWake } from './voice/useWake'
import { useGamepad } from './gamepad/useGamepad'
import { useBusyWatchdog } from './store/useBusyWatchdog'
import { PadHints } from './gamepad/PadHints'
import { useDarkTheme } from './theme'

/** Ctrl+W: a study page's reader closes its focused file first (it cancels the event), else the page. */
function closeKey(): void {
  const ev = new Event('study-close-tab', { cancelable: true })
  if (window.dispatchEvent(ev)) void closeTab(useStore.getState().activeTab)
}

function App(): React.JSX.Element {
  const name = useStore((s) => s.characterName)
  const characterRev = useStore((s) => s.characterRev)
  /** The pet shows her (and owns the microphone) while it is open */
  const [petOpen, setPetOpen] = useState(false)

  useBridge()
  useSfx()
  useWake(!petOpen)
  useGamepad()
  useBusyWatchdog()

  useEffect(() => {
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
      } else if (e.key.toLowerCase() === 'u' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        st.setUsageOpen(!st.usageOpen)
      } else if (e.key.toLowerCase() === 'm' && e.ctrlKey && e.shiftKey) {
        e.preventDefault()
        toggleTalk()
      } else if (e.key.toLowerCase() === 'w' && e.ctrlKey && !e.shiftKey) {
        e.preventDefault()
        closeKey()
      } else if (e.key.toLowerCase() === 't' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        st.setNewPageOpen(true)
      } else if (e.key === 'Tab' && e.ctrlKey && st.tabs.length > 1) {
        e.preventDefault()
        const i = st.tabs.findIndex((t) => t.id === st.activeTab)
        const n = st.tabs.length
        switchTab(st.tabs[(i + (e.shiftKey ? n - 1 : 1)) % n].id)
      } else if (/^[1-9]$/.test(e.key) && (e.ctrlKey || e.metaKey) && st.tabs[+e.key - 1]) {
        e.preventDefault()
        switchTab(st.tabs[+e.key - 1].id)
      } else if (e.key.toLowerCase() === 'p' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        void window.api.togglePet(true)
      } else if (
        e.key === 'Escape' &&
        st.busy &&
        !st.permissions.length &&
        !st.settingsOpen &&
        !st.sessionsOpen &&
        !st.gitOpen &&
        !st.extensionsOpen &&
        !st.usageOpen &&
        !st.newPageOpen &&
        !st.sceneAdjust &&
        !st.rewindItem
      ) {
        e.preventDefault()
        void window.api.interrupt()
      }
    }
    window.addEventListener('keydown', onKey)
    const offCloseTab = window.api.onCloseTabKey(closeKey)
    // The microphone lives with the avatar: hand talk mode to the pet and take it back after.
    const offPet = window.api.onPetChanged((open) => {
      setPetOpen(open)
      if (open) stopTalk({ report: false })
      else
        void window.api.talkWanted().then((on) => {
          if (on) void startTalk()
        })
      // A ringing reminder follows the window that is showing.
      const st = useStore.getState()
      st.setAlarmHere(!open && st.timers.some((t) => t.ringing))
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      offCloseTab()
      offPet()
    }
  }, [])

  useEffect(() => {
    window.api.getCharacter().then((c) => useStore.getState().setCharacterName(c.name))
  }, [characterRev])
  const mode = useStore((s) => activePage(s)?.mode ?? 'work')
  const studyView = useStore((s) => s.studyView)
  const hasPage = useStore((s) => s.tabs.length > 0)
  const darkStage = useStore((s) =>
    isDarkScene(s.settings?.ui.scene ?? 'window-light', s.splatScenes)
  )
  const pip = useStore((s) => s.studyPip)
  const stage3d = useStore((s) => s.settings?.ui.stage3d ?? true)
  const darkTheme = useDarkTheme()
  // The HUD over the stage reads against the scene; with the 3D stage off or the study reader
  // covering it, against the app theme.
  const overScene = stage3d && !(mode === 'study' && studyView !== 'chat')
  const stageTone = (overScene ? darkStage : darkTheme) ? 'dark' : 'light'

  return (
    <div className="app" data-mode={mode} data-study-view={studyView} data-pip={pip ? '1' : '0'}>
      <section
        className="stage"
        aria-label="Avatar"
        data-tone={stageTone}
        data-stage3d={stage3d ? '1' : '0'}
      >
        {/* The 3D stage switched off remounts without WebGL, so it holds no GPU memory. */}
        <Stage key={`${characterRev}:${stage3d ? '3d' : 'flat'}`} />
        <StudyReader />
        <NavBar />
        <div className="stage-left">
          <MusicBar />
          <TimerChip />
          <TodoDock />
          <BriefingCard />
        </div>
        <ChapterCard />
        <DbhFx />
        <QuestionCard />
        <div className="stage-right">
          <Objective />
          <DbhNotices />
          <Toasts />
        </div>
        <Subtitle name={name} />
        <SceneAdjust />
        <TalkIndicator />
        <div className="stage-strip">
          <StatusReadout />
          <Meters />
        </div>
      </section>
      <section className="panel" aria-label="Log">
        <PanelResizer />
        <TabStrip />
        {hasPage ? (
          <>
            <SessionBar />
            <LogPanel />
            <InputBar />
          </>
        ) : (
          <NoPage />
        )}
      </section>
      <PermissionDial />
      <PlanReview />
      <AskQuestion />
      <SettingsPanel />
      <SessionsPanel />
      <GitPanel />
      <ExtensionsPanel />
      <UsagePanel />
      <RewindDialog />
      <NewPageDialog />
      <TimerPanel />
      <AlarmCard />
      <MusicPlayer />
      <BootScreen />
      <PadHints />
      <ShutdownOverlay />
    </div>
  )
}

export default App
