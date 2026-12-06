import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  dialog,
  Notification,
  protocol,
  net,
  Menu,
  Tray,
  nativeTheme,
  session as electronSession
} from 'electron'
import { judgeAnswer, judgeMessage, worthJudging } from './regard'
import { basename, dirname, join, normalize, relative, resolve, isAbsolute } from 'node:path'
import dns from 'node:dns'
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync, type Stats } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { PetWindow } from './pet'
import { openTerminal } from './terminal'
import { agentCommand, claudeCli } from './claude/cliPath'
import { TimerService } from './timers'
import { TodoService } from './todos'
import { MusicService } from './music'
import { BondService, dayStart, today } from './bond'
import { fetchBriefingFeed } from './briefingFeed'
import { askOnce } from './claude/helper'
import { QUESTIONS, nextQuestion } from './questionnaire'
import { provideAvatarTools } from './claude/avatarTools'
import {
  isSceneId,
  isSplatScene,
  sceneName,
  type SceneId,
  type SplatMeta,
  type SplatScene,
  type SplatSceneId,
  SPLAT_EXTS
} from '../shared/scenes'
import { SplatLibrary } from './scenes'
import { fileResponse } from './fileResponse'
import { speakerOf, stripAppPrefix } from '../shared/appPrefix'
import { folderName } from './music'
import { APP_NAME } from '../shared/app'
import { Pages, engineFor, sourceFor, type Page } from './claude/pages'
import { ENGINE_NAMES, Transcripts, toolLine, type HandoffTurn } from './backend/handoff'
import { SessionRegistry, ownedFolder } from './sessions/registry'
import { copyOut, inside, listFiles } from './sessions/files'
import { STUDY_TOOLS, studySystemPrompt } from './study/prompt'
import * as study from './study/service'
import { StudyWatcher, listDir, resolveIn, stamp, studyRoot } from './study/files'
import { StudyIndexer, search as studySearch, walkFiles } from './study/indexer'
import { officeTool } from './study/convert'
import { renderSvg } from './study/vector'
import { STUDY_EXTENSIONS } from '../shared/studyFiles'
import type {
  AppSettings,
  AppNotice,
  Attachment,
  AvatarEvent,
  ChatSource,
  WorkEngine,
  CharacterConfig,
  AppSession,
  ClaudeEvent,
  EffortLevel,
  NewSessionRequest,
  HookEntry,
  McpAddRequest,
  PermissionDecision,
  PermissionExtra,
  PermissionMode,
  MemoryState,
  RewindRequest,
  StudyAnnotations,
  StudyChange,
  StudyLayout,
  StudyWorkspace,
  Timer,
  TodoEntry,
  UsageUnit,
  MusicAction,
  MusicMode,
  BondState,
  Briefing,
  Question,
  LimitWindow,
  MusicState,
  TabsState,
  ServiceName,
  ServiceState,
  SettingsPatch,
  SpokenLine,
  GitStatus,
  TalkCue
} from '../shared/types'
import { readAttachment } from './claude/attachments'
import * as ext from './extensions'
import * as cfg from './claudeConfig'
import * as git from './git'
import { Dictation } from './voice/dictation'
import { listClaudeSessions, type SessionProfile } from './claude/session'
import {
  characterInfo,
  charactersRoot,
  scenesRoot,
  getBundle,
  listCharacters,
  listVoiceCandidates,
  loadCharacter,
  saveCharacter,
  useVoiceCandidate,
  type Character
} from './character'
import { Narrator, type WorkTabRef } from './narrator/narrator'
import { DEFAULT_PROMPT_TEMPLATE, SettingsStore } from './settings'
import { GptSovitsTts } from './tts/gptSovits'
import { ServiceManager } from './services'
import { UsageLog } from './usageLog'
import { setHelperUsageSink } from './claude/helperUsage'
import {
  configureLlm,
  geminiKey,
  geminiModels,
  keyStatus,
  setKey,
  stopLlmHelpers,
  testGemini
} from './llm'
import { holdLocal, releaseAllLocal, releaseLocal } from './llm/localLlm'
import { ApiChatSession } from './backend/apiChat'
import { AcpSession } from './backend/acp'
import type { Backend } from './backend/types'
import { transcriptToEvents } from './claude/history'
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk'
import { ChloeMemory } from './memory'
import { formatDuration } from '../shared/format'
import { LimitsTracker } from './claude/limits'
import type { UiAction } from '../shared/appControl'
import {
  CHAT_LIGHT_TOOLS,
  ENGLISH_LEARNING_NOTE,
  ENGLISH_LEARNING_OFF_NOTE,
  asksForTools,
  chatSystemPrompt,
  handoffNote
} from './chat'

// Serves character assets (VRM, VRMA) to the renderer from the characters directory.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'avatar',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  },
  // pdf.js data (cmaps, fonts, wasm) and files next to a studied Markdown document.
  {
    scheme: 'pdfjs',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  },
  {
    scheme: 'studydoc',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  },
  // Stage backgrounds (assets/scenes, and the 3D scans in ~/AI_Avatar/Scenes) and the music library (played by <audio>, with seeking).
  {
    scheme: 'scene',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  },
  {
    scheme: 'music',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
])

const APP_ID = 'com.cyberlife.assistant'

const here = fileURLToPath(new URL('.', import.meta.url))
const preloadPath = join(here, '../preload/index.mjs')
let mainWindow: BrowserWindow | null = null
let pet: PetWindow | null = null
let tray: Tray | null = null

/** Load the renderer; the hash picks the view (empty: the full app, "pet": pet mode). */
function loadRenderer(win: BrowserWindow, hash = ''): void {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'] + (hash ? `#${hash}` : ''))
  } else {
    win.loadFile(join(here, '../renderer/index.html'), hash ? { hash } : undefined)
  }
}

/**
 * State goes to every window. Avatar events (speech, subtitles, expressions) go only to the
 * window showing the avatar — the pet while it is open — so her voice plays once.
 */
function send(
  channel: string,
  payload?:
    | ClaudeEvent
    | AvatarEvent
    | AppSettings
    | ServiceState[]
    | MemoryState
    | TabsState
    | Timer[]
    | TodoEntry[]
    | MusicState
    | SplatScene[]
    | StudyChange
    | { page: string; done: number; total: number }
    | BondState
    | Briefing
    | { over: boolean; what: string }
    | AppNotice
    | boolean,
  /** The page a Claude event came from */
  page?: string
): void {
  if (channel === 'avatar:event') {
    ;(pet?.window ?? mainWindow)?.webContents.send(channel, payload)
    const ev = payload as AvatarEvent
    if (ev.t === 'say') speaking(ev.id, true)
    return
  }
  for (const win of [mainWindow, pet?.window]) win?.webContents.send(channel, payload, page)
}

/** Lines sent to be spoken and not yet reported done (by id, with when they started) */
const speakingLines = new Map<string, number>()

/**
 * The music player (main window) lowers the music while she speaks — in whichever window she
 * is speaking from, so main tracks it rather than the player's own window.
 */
function speaking(id: string, on: boolean): void {
  const now = Date.now()
  if (on) speakingLines.set(id, now)
  else speakingLines.delete(id)
  // A line whose end never got reported stops counting after a minute.
  for (const [k, t] of speakingLines) if (now - t > 60_000) speakingLines.delete(k)
  mainWindow?.webContents.send('music:duck', speakingLines.size > 0)
}

/** Back to the full window (leaves pet mode). */
function showMain(): void {
  pet?.close()
  mainWindow?.show()
  mainWindow?.focus()
}

function updateTray(): void {
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Show ${APP_NAME}`, click: showMain },
      {
        label: 'Pet mode',
        type: 'checkbox',
        checked: !!pet?.open,
        click: () => (pet?.open ? showMain() : pet?.show())
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ])
  )
}

/** Desktop notification while the window is in the background; clicking it brings the app back. */
function notify(title: string, body: string): void {
  const win = mainWindow
  if (!win || win.isFocused() || !Notification.isSupported()) return
  const n = new Notification({ title, body, ...(process.platform === 'linux' ? { icon } : {}) })
  n.on('click', showMain)
  n.show()
  win.flashFrame(true)
}

/** Short description of what a permission request is for. */
function requestSummary(ev: Extract<ClaudeEvent, { t: 'permission-request' }>): string {
  if (ev.toolName === 'ExitPlanMode') return 'Plan ready for review'
  const i = ev.input
  if (ev.toolName === 'AskUserQuestion') {
    const q = Array.isArray(i.questions) ? (i.questions[0] as { question?: unknown }) : undefined
    return String(q?.question ?? 'Claude has a question').slice(0, 120)
  }
  const first = [i.command, i.file_path, i.notebook_path, i.url, i.query, i.reason, ev.title].find(
    (v) => typeof v === 'string' && v
  )
  return String(first ?? '').slice(0, 120)
}

/** Everything tied to the active character; rebuilt when the character or its files change. */
class Runtime {
  readonly character: Character
  readonly tts: GptSovitsTts
  readonly narrator: Narrator
  readonly memory: ChloeMemory
  readonly bond: BondService

  constructor(id: string, settings: () => AppSettings) {
    this.character = loadCharacter(id)
    this.bond = new BondService(
      this.character.id,
      (b) => send('bond:changed', b),
      (kind, delta, label) => {
        if (!settings().ui.dbh.notices) return
        send('avatar:event', {
          t: 'notice',
          kind,
          dir: delta > 0 ? 'up' : 'down',
          label,
          delta: Math.round(delta)
        })
      }
    )
    this.memory = new ChloeMemory(
      this.character.id,
      this.character.config.name,
      settings,
      (state, contextChanged) => {
        send('memory:changed', state)
        // The narrator's system prompt embeds the long-term memory; rebuild it.
        if (contextChanged) this.narrator.resetSummarizer()
      },
      // Something she chose to remember: the game's unlock.
      (fact) => {
        if (settings().ui.dbh.notices)
          send('avatar:event', { t: 'unlock', label: 'Memory unlocked', detail: fact })
      }
    )
    this.tts = new GptSovitsTts(this.character, settings, (ok, detail) =>
      send('avatar:event', { t: 'tts-status', ok, detail })
    )
    this.narrator = new Narrator(
      this.character,
      this.tts,
      settings,
      (ev) => send('avatar:event', ev),
      // Idle remarks only while the main window is in front: the pet stays quiet so the user can
      // rest (it still reports turns, reads approvals and rings reminders).
      () => !!mainWindow?.isFocused() && !pet?.open,
      this.memory
    )
    this.narrator.bond = this.bond
    this.narrator.ambience = () => currentAmbience()
    this.warmup()
  }

  warmup(): void {
    const lines = Object.values(this.character.config.lines).flat()
    void this.tts.warmup(lines.map((l) => l.speech))
  }

  dispose(): void {
    this.tts.clearCache()
    this.narrator.dispose()
    this.memory.dispose()
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0c1020' : '#eef1f4',
    autoHideMenuBar: true,
    title: APP_NAME,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: preloadPath,
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('focus', () => mainWindow?.flashFrame(false))
  mainWindow.on('closed', () => (mainWindow = null))

  loadRenderer(mainWindow)
}

// No video is ever decoded or encoded here. Without this, Chromium probes VA-API at every launch
// and logs "vaInitialize failed" on machines without a working VA-API driver (harmless but noisy).
app.commandLine.appendSwitch('disable-accelerated-video-decode')
app.commandLine.appendSwitch('disable-accelerated-video-encode')
// Switching the 3D stage off restarts the GPU process to give its VRAM back (see gpu:release);
// without this, a few restarts would make Chromium fall back to software rendering for good.
app.commandLine.appendSwitch('disable-gpu-process-crash-limit')

// Some networks resolve Google APIs to IPv6 only while having no IPv6 route (here: just
// tailscale0), so Node's fetch hangs until it times out. IPv4 first avoids it.
dns.setDefaultResultOrder('ipv4first')

// The packaged app is called CyberLife Assistant, which would move its data to a new folder:
// keep settings, sessions and memory where they have always been (tests pass --user-data-dir).
if (!app.commandLine.hasSwitch('user-data-dir'))
  app.setPath('userData', join(app.getPath('appData'), 'ai-avatar'))

/** Files that would run something when "opened" (a launcher, a script, a program) */
const RUNNABLE =
  /\.(desktop|sh|bash|zsh|fish|command|run|bin|appimage|exe|msi|bat|cmd|com|ps1|vbs|jar|py|pl|rb|deb|rpm|flatpakref)$/i

/**
 * Open a file in its default app, the way a double-click would, except anything that would run
 * code: links come from Claude's replies (which can quote web pages), so a script, launcher or
 * program is only shown in its folder. Returns an error message, '' when it worked.
 */
async function openFileSafely(full: string): Promise<string> {
  let st: Stats
  try {
    st = statSync(full)
  } catch {
    return `No such file: ${full}`
  }
  if (st.isFile() && (RUNNABLE.test(full) || (st.mode & 0o111) !== 0)) {
    shell.showItemInFolder(full)
    return ''
  }
  return shell.openPath(full)
}

/** A link clicked in a window: web pages go to the browser, files to their default app. */
function openOutside(url: string): void {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
  else if (/^file:/i.test(url)) void openFileSafely(fileURLToPath(url))
}

// No window ever leaves the app's own page: a clicked link (a file Claude wrote, a web page)
// would otherwise replace the whole UI with a blank page or a download.
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler((details) => {
    openOutside(details.url)
    return { action: 'deny' }
  })
  wc.on('will-navigate', (ev, url) => {
    const page = (u: string): string => u.replace(/[?#].*$/, '')
    if (page(url) === page(wc.getURL())) return
    ev.preventDefault()
    openOutside(url)
  })
})

/** Music and background, in one line (set once the music service exists) */
let currentAmbience: () => string = () => ''

// One instance per data folder: opening it again (launcher, AppImage, dev) shows the running one.
if (!app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', () => (pet?.open ? pet.show() : showMain()))

app.whenReady().then(() => {
  electronApp.setAppUserModelId(APP_ID)

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  const root = charactersRoot()
  protocol.handle('avatar', async (req) => {
    const url = new URL(req.url)
    const file = join(root, normalize(decodeURIComponent(url.pathname)))
    const r = relative(root, file)
    if (r.startsWith('..') || isAbsolute(r)) return new Response('Forbidden', { status: 403 })
    // Optional assets (the game's sound clips, the logo) may not be fetched: a plain 404.
    if (!existsSync(file)) return new Response('Not found', { status: 404 })
    const res = await net.fetch(pathToFileURL(file).toString())
    const headers = new Headers(res.headers)
    headers.set('access-control-allow-origin', '*')
    return new Response(res.body, { status: res.status, headers })
  })

  // scene://<id>/<file> (assets/scenes), scene://splats/<slug>/<file> (3D scans)
  const scenes = scenesRoot()
  const splats = new SplatLibrary()
  protocol.handle('scene', async (req) => {
    const url = new URL(req.url)
    const scan = url.host === 'splats'
    const base = scan ? splats.root : scenes
    const file = join(base, scan ? '' : url.host, normalize(decodeURIComponent(url.pathname)))
    const r = relative(base, file)
    if (!r || r.startsWith('..') || isAbsolute(r)) return new Response('Forbidden', { status: 403 })
    if (!existsSync(file)) return new Response('Not found', { status: 404 })
    // Scans: ranges, for Spark's paged LoD files.
    if (scan) return fileResponse(req, file, 'application/octet-stream')
    const res = await net.fetch(pathToFileURL(file).toString())
    const headers = new Headers(res.headers)
    headers.set('access-control-allow-origin', '*')
    return new Response(res.body, { status: res.status, headers })
  })

  // Dictation needs the microphone; nothing else asks for device permissions.
  electronSession.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
    cb(permission === 'media')
  )
  electronSession.defaultSession.setPermissionCheckHandler(
    (_wc, permission) => permission === 'media'
  )

  const store = new SettingsStore()
  const settings = (): AppSettings => store.current
  // Small calls moved to a fallback (Gemini out of quota / overloaded) or back: tell the user once.
  configureLlm(settings, (provider, why) =>
    send('app:notice', {
      label: 'SMALL MODEL',
      tone: provider === 'gemini' ? 'info' : 'warn',
      detail:
        provider === 'gemini'
          ? 'Gemini is answering again (narration, translation, memory).'
          : `Gemini unavailable (${why.slice(0, 80)}); narration and translation use ${provider === 'opencode' ? "OpenCode's free models" : 'the local model'} for now.`
    } satisfies AppNotice)
  )
  // Chromium's own controls (fields, dropdowns, scrollbars) and prefers-color-scheme follow the
  // app's theme; 'system' reads the desktop's colour scheme (xdg portal).
  nativeTheme.themeSource = settings().ui.theme
  const defaultCwd = settings().claude.defaultCwd || process.env.AVATAR_CWD || homedir()

  let rt = new Runtime(settings().character, settings)
  const services = new ServiceManager(settings, (all, changed) => {
    send('services:event', all)
    // The warmup at startup failed while the server was down; redo it now that it answers.
    if (changed.name === 'tts' && (changed.status === 'ready' || changed.status === 'external')) {
      rt.tts.clearCache()
      rt.warmup()
      send('avatar:event', { t: 'tts-status', ok: true, detail: 'GPT-SoVITS online' })
    } else if (changed.name === 'tts' && changed.status === 'stopped')
      send('avatar:event', { t: 'tts-status', ok: false, detail: 'Stopped' })
  })
  // Hands the daily question to the (new) narrator; set where the questionnaire lives, below.
  let attachQuestions = (): void => {}
  const reloadCharacter = (): void => {
    rt.dispose()
    rt = new Runtime(settings().character, settings)
    attachQuestions()
    rt.narrator.petOpen = !!pet?.open
    send('app:character-changed')
  }

  store.onChange((next, prev) => {
    if (next.character !== prev.character) {
      reloadCharacter()
    } else {
      const voiceChanged = JSON.stringify(next.voice) !== JSON.stringify(prev.voice)
      const narratorChanged =
        voiceChanged || JSON.stringify(next.narrator) !== JSON.stringify(prev.narrator)
      if (voiceChanged) {
        rt.tts.clearCache()
        rt.warmup()
      }
      if (narratorChanged) rt.narrator.resetSummarizer()
      if (next.voice.lipSync === 'phonemes' && prev.voice.lipSync !== 'phonemes')
        void services.ensure('stt')
    }
    if (JSON.stringify(next.ui.pet) !== JSON.stringify(prev.ui.pet)) pet?.resize()
    if (next.ui.theme !== prev.ui.theme) nativeTheme.themeSource = next.ui.theme
    send('settings:changed', next)
  })

  const usage = new UsageLog()
  setHelperUsageSink((u) => usage.recordHelper(u))
  // Plan usage meters: follow the active page's provider first (Antigravity or Claude), falling
  // back to any other running page with plan limits when the active page is chat / OpenCode / OMP.
  const limits = new LimitsTracker(
    () => {
      const cur = pages.active()
      const all = pages.all()
      return [cur, ...all.filter((p) => p !== cur)]
        .filter((p): p is Page => !!p && (p.session.kind === 'claude' || p.session.kind === 'acp'))
        .map((p) => p.session)
    },
    (l) => {
      send('claude:event', { t: 'limits', ...l })
      usage.recordLimits(l.fiveHour, l.week, l.source)
      checkPlanUsage(l.fiveHour, l.week)
    }
  )

  /**
   * How a session of each mode runs. Work: Claude Code as configured. Chat: the avatar herself,
   * light (her own prompt, web tools) until a message needs files or commands, then full Claude
   * Code on the same transcript. Study: a tutor with its own prompt and reading / note tools.
   */
  const profileFor = (sess: () => AppSession): SessionProfile => {
    const mode = sess().mode
    const own = mode === 'chat' ? 'chat' : mode === 'study' ? 'study' : null
    const model = (): string => sess().model || (own ? settings()[own].model : '')
    const effort = (): EffortLevel | '' => sess().effort || (own ? settings()[own].effort : '')
    if (mode === 'work') return { model, effort }
    if (mode === 'chat')
      return {
        model,
        effort,
        permissionMode: 'acceptEdits',
        autoAllow: CHAT_LIGHT_TOOLS,
        memoryTool: true,
        appendSystemPrompt: () =>
          chatSystemPrompt(
            rt.character,
            settings(),
            [rt.memory.promptBlock(), rt.bond.promptBlock()].filter(Boolean).join('\n\n')
          ),
        custom: () =>
          sess().full
            ? null
            : {
                systemPrompt: chatSystemPrompt(
                  rt.character,
                  settings(),
                  [rt.memory.promptBlock(), rt.bond.promptBlock()].filter(Boolean).join('\n\n'),
                  true
                ),
                tools: CHAT_LIGHT_TOOLS,
                noThinking: true
              }
      }
    return {
      model,
      effort,
      // Reading and looking things up never needs a click; writing files and running commands
      // always does (default mode, and no "allow for this session" on those tools).
      permissionMode: 'default',
      autoAllow: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'],
      askEveryTime: ['Write', 'Edit', 'Bash'],
      // …but silent reads only next to the document and in the session's folder.
      autoAllowWithin: () => {
        const s = sess()
        return s.doc || s.folder ? [s.cwd, studyRoot(s)] : [s.cwd]
      },
      custom: () => ({ systemPrompt: studySystemPrompt(sess(), sess().pages), tools: STUDY_TOOLS })
    }
  }

  /** The narrator's view of a page */
  const pageRef = (page: Page): WorkTabRef => {
    const s = pages.sessionOf(page)
    return {
      id: page.id,
      name: s.name,
      mode: s.mode,
      active: page === pages.active(),
      many: pages.all().length > 1,
      ...(s.mode !== 'chat' ? { agent: ENGINE_NAMES[pages.engineOf(s)] } : {})
    }
  }

  // One Claude Code session per page; events carry the page they came from.
  const registry = new SessionRegistry()
  const studyWatchers = new Map<string, StudyWatcher>()
  /** Background page-text indexing per study page (kept while the page is open) */
  const studyIndexers = new Map<string, StudyIndexer>()
  /** Pages that continue by themselves when a plan usage limit lifts, and when that is expected */
  const autoResume = new Map<string, ReturnType<typeof setTimeout> | null>()
  const limitResets = new Map<string, string | null>()
  /** Pages where the user cancelled the automatic continue (until their next successful turn) */
  const resumeOptOut = new Set<string>()
  const cancelResume = (id: string): void => {
    const t = autoResume.get(id)
    if (t) clearTimeout(t)
    autoResume.delete(id)
  }
  const scheduleResume = (id: string, resetsAt: string | null): void => {
    const old = autoResume.get(id)
    if (old) clearTimeout(old)
    // A little after the reset; without a known time, look again in 5 minutes.
    const wait = resetsAt ? Math.max(0, Date.parse(resetsAt) - Date.now()) + 20_000 : 300_000
    autoResume.set(
      id,
      setTimeout(() => {
        autoResume.set(id, null)
        void (async () => {
          try {
            const page = pages.pick(id)
            await pages.ensure(page)
            rt.narrator.limitLine('limitBack')
            await page.session.send(
              'Your usage limit has reset. Please continue the work that was interrupted.'
            )
          } catch (err) {
            console.error('[limit] auto-resume failed:', err)
            autoResume.delete(id)
          }
        })()
      }, wait)
    )
  }
  /**
   * Who answers chat pages by default: auto = Gemini once a key is set, otherwise Claude — or,
   * once Claude is retired, the local model.
   */
  const chatSource = (): ChatSource => {
    const c = settings().chat.source
    const retired = settings().claude.retired
    if (c === 'auto' || (c === 'claude' && retired))
      return geminiKey() ? 'gemini' : retired ? 'local' : 'claude'
    return c
  }
  /** A Claude page's conversation from its transcript on disk, for handing it to another agent */
  const legacyClaude = async (s: AppSession): Promise<Omit<HandoffTurn, 'engine'>[]> => {
    if (!s.claudeSessionId) return []
    const msgs = await getSessionMessages(s.claudeSessionId, { dir: s.cwd })
    const out: Omit<HandoffTurn, 'engine'>[] = []
    let at = 0
    for (const ev of transcriptToEvents(msgs)) {
      if ((ev.t === 'user' || ev.t === 'text') && ev.at) at = ev.at
      if (ev.t === 'user' && ev.text.trim()) out.push({ role: 'user', text: ev.text, at })
      else if (ev.t === 'text' && ev.text.trim()) out.push({ role: 'assistant', text: ev.text, at })
      else if (ev.t === 'tool-use' && !ev.parentId)
        out.push({ role: 'tool', text: toolLine(ev.name, ev.input), at })
    }
    return out
  }
  /**
   * A page's backend ran out of quota (or is overloaded): offer the fallback the user picks by
   * hand — the local model for a Gemini chat, OpenCode for an Antigravity page. Once per page
   * every 10 minutes.
   */
  const quotaNoticeAt = new Map<string, number>()
  const quotaNotice = (page: Page, s: AppSession, message: string): void => {
    if (
      !/quota|rate limit|exhausted|overloaded|high demand|limit reached|\b429\b|\b503\b/i.test(
        message
      )
    )
      return
    if ((quotaNoticeAt.get(page.id) ?? 0) > Date.now()) return
    let notice: AppNotice | null = null
    if (s.mode === 'chat' && pages.sourceOf(s) === 'gemini')
      notice = {
        label: 'GEMINI UNAVAILABLE',
        tone: 'warn',
        detail: `${s.name}: Gemini can't answer right now (quota or overload). The local model can take over this chat.`,
        action: { label: 'Use local model', kind: 'chat-source', value: 'local', page: page.id }
      }
    else if (s.mode !== 'chat' && pages.engineOf(s) === 'agy')
      notice = {
        label: 'ANTIGRAVITY QUOTA',
        tone: 'warn',
        detail: `${s.name}: Antigravity can't continue (quota). OpenCode's free models can take over; the conversation goes along.`,
        action: { label: 'Use OpenCode', kind: 'engine', value: 'opencode', page: page.id }
      }
    if (!notice) return
    quotaNoticeAt.set(page.id, Date.now() + 10 * 60_000)
    send('app:notice', notice)
  }
  /** Every work / study page's own short log, so another agent can take a conversation over */
  const transcripts = new Transcripts(join(app.getPath('userData'), 'transcripts'), legacyClaude)
  /** A chat page's earlier Claude conversation, carried over the first time it uses an API */
  const claudeTurns = async (
    s: AppSession
  ): Promise<{ role: 'user' | 'assistant'; text: string; at?: number }[]> => {
    if (!s.claudeSessionId) return []
    const msgs = await getSessionMessages(s.claudeSessionId, { dir: s.cwd })
    const out: { role: 'user' | 'assistant'; text: string; at?: number }[] = []
    for (const ev of transcriptToEvents(msgs)) {
      if (
        ev.t === 'user' &&
        ev.text.trim() &&
        !ev.text.startsWith('(Your tools are available now.)')
      )
        out.push({ role: 'user', text: ev.text, at: ev.at })
      else if (ev.t === 'text' && ev.text.trim() && !asksForTools(ev.text)) {
        const last = out[out.length - 1]
        if (last?.role === 'assistant') last.text += `\n${ev.text}`
        else out.push({ role: 'assistant', text: ev.text, at: ev.at })
      }
    }
    return out
  }
  /**
   * A page's session when it isn't Claude Code: chat pages whose source is Gemini or the local
   * model run on a chat API; work / study pages whose engine is another agent run over ACP.
   */
  const makeBackend = (sess: () => AppSession, pageId: string): Backend | null => {
    const s = sess()
    if (s.mode !== 'chat') {
      const engine = engineFor(s, settings())
      if (engine === 'claude') return null
      const study = s.mode === 'study'
      return new AcpSession({
        agent: engine,
        // A bare name is looked up in the usual folders too (a desktop launch has a short PATH).
        command: agentCommand(engine, settings().agents[engine]),
        args: ['acp'],
        appendSystemPrompt: () =>
          study ? studySystemPrompt(sess(), sess().pages) : settings().claude.appendSystemPrompt,
        model: () => sess().model ?? '',
        effort: () => sess().effort ?? '',
        permissionMode: () => (study ? 'default' : settings().claude.defaultPermissionMode),
        addDirs: () => {
          const cur = sess()
          return study && (cur.doc || cur.folder) ? [studyRoot(cur)] : []
        },
        // omp on a local model (desk/…): load it through llm-ctl while the page is open.
        // agy: switching between Gemini and Claude/GPT models switches the active quota pool.
        onModel: (id) => {
          const endpoint = settings().local.endpoint
          if (engine === 'omp' && id?.startsWith('desk/'))
            void holdLocal(pageId, endpoint, id.slice(5)).catch((err) =>
              console.error('[omp] local model:', (err as Error).message)
            )
          else releaseLocal(pageId, endpoint)
          if (engine === 'agy' && id && pages.active()?.id === pageId) limits.refresh(true)
        },
        onRemote: engine === 'agy' ? (on) => pages.syncAgyRemote(on) : undefined,
        handoff: (fresh) => transcripts.handoff(sess(), engine, fresh)
      })
    }
    const source = sourceFor(s, settings(), chatSource)
    if (source === 'claude') return null
    return new ApiChatSession({
      source,
      appId: s.id,
      pageId,
      settings,
      model: () => sess().model ?? '',
      effort: () => sess().effort ?? '',
      system: () =>
        chatSystemPrompt(
          rt.character,
          settings(),
          [rt.memory.promptBlock(), rt.bond.promptBlock()].filter(Boolean).join('\n\n'),
          'api'
        ),
      importClaude: () => claudeTurns(sess())
    })
  }

  const pages: Pages = new Pages(
    settings,
    registry,
    profileFor,
    (page, ev) => {
      if (limits.observe(ev)) return
      if (ev.t === 'limit-hit') {
        limitResets.set(page.id, ev.resetsAt)
        // Continuing is the default; keep waiting too when the reset time moved
        if (!resumeOptOut.has(page.id)) {
          const first = !autoResume.has(page.id)
          scheduleResume(page.id, ev.resetsAt)
          if (first) rt.narrator.limitLine('limitAuto')
        }
        ev.auto = autoResume.has(page.id)
      }
      if (ev.t === 'result' && !ev.isError) {
        autoResume.delete(page.id)
        resumeOptOut.delete(page.id)
      }
      send('claude:event', ev, page.id)
      const ref = pageRef(page)
      rt.narrator.handle(ev, ref)
      const s = pages.sessionOf(page)
      if (s.mode !== 'chat') transcripts.record(s, pages.engineOf(s), ev)
      if (ev.t === 'error') quotaNotice(page, s, ev.message)
      if (ev.t === 'result') {
        const source = s.mode === 'chat' ? pages.sourceOf(s) : pages.engineOf(s)
        usage.recordTurn(ev, s.cwd, page.session.sessionId, source)
        void checkBudget()
        if (!ev.interrupted) rt.bond.turnDone(!ev.isError)
      }
      if (ev.t === 'user') {
        rt.bond.heard(stripAppPrefix(ev.text))
        // Only what is said to her (chat pages, typed or spoken) shows how the user regards her;
        // work and study pages are instructions for Claude Code.
        if (s.mode === 'chat') void judgeRegard(stripAppPrefix(ev.text))
        if (s.mode === 'work' && s.chapter === '') void openChapter(s.id, stripAppPrefix(ev.text))
        if (s.mode !== 'chat') void summarizeObjective(page.id, stripAppPrefix(ev.text))
      }
      const n = settings().ui.notifications
      const who = ref.many ? `${rt.character.config.name} · ${s.name}` : rt.character.config.name
      if (ev.t === 'permission-request' && n.permission) {
        notify(
          `${who} · ${ev.toolName === 'AskUserQuestion' ? 'Question' : `Approval needed: ${ev.toolName}`}`,
          requestSummary(ev)
        )
      } else if (
        ev.t === 'result' &&
        n.done &&
        s.mode !== 'chat' &&
        !ev.interrupted &&
        ev.durationMs > 10_000
      ) {
        const secs = formatDuration(ev.durationMs)
        notify(
          `${who} · ${ev.isError ? 'Task failed' : 'Task complete'}`,
          ev.isError
            ? `${ev.subtype} · ${secs}`
            : `${secs} · ${ev.text.replace(/\s+/g, ' ').slice(0, 120)}`
        )
      }
    },
    () => {
      send('tabs:changed', pages.list())
      // A closed study page stops watching its folder.
      for (const [id, w] of studyWatchers)
        if (!pages.get(id)) {
          w.close()
          studyWatchers.delete(id)
        }
      for (const [id, x] of studyIndexers)
        if (!pages.get(id)) {
          x.stop()
          studyIndexers.delete(id)
        }
    },
    makeBackend
  )
  pages.chatSource = chatSource
  /** The active page's folder (git, extensions, attachments) */
  const cwd = (): string => {
    const page = pages.active()
    return page ? pages.sessionOf(page).cwd : defaultCwd
  }

  protocol.handle('pdfjs', (req) => study.servePdfjs(req))
  protocol.handle('studydoc', (req) => study.serveDocFile(req, (id) => registry.get(id)))

  // Study pages: the folder or document, its files, text index and annotations, translation,
  // reading aloud. A study page shown in the reader watches its folder (studyWatchers).
  /** The model the study page itself uses (its own pick, else Study's, else Claude Code's); empty = CLI default */
  const studyModel = (s: AppSession): string =>
    s.model || settings().study.model || settings().claude.model
  const studySession = (pageId: string): AppSession => {
    const s = pages.sessionOf(pages.pick(pageId))
    if (s.mode !== 'study') throw new Error('Not a study page')
    return s
  }
  ipcMain.handle('study:workspace', (_e, pageId: string): StudyWorkspace => {
    const s = studySession(pageId)
    return {
      root: studyRoot(s),
      ...(s.folder ? {} : { single: basename(s.doc ?? '') }),
      office: !!officeTool(),
      layout: s.studyLayout ?? null
    }
  })
  ipcMain.handle('study:layout', (_e, pageId: string, layout: StudyLayout) =>
    registry.update(studySession(pageId).id, { studyLayout: layout })
  )
  ipcMain.handle('study:list', (_e, pageId: string, dir: string) => {
    const s = studySession(pageId)
    return study.withMarks(s, listDir(s, dir))
  })
  ipcMain.handle('study:files', (_e, pageId: string) => {
    const s = studySession(pageId)
    return s.folder ? walkFiles(s.folder, s.cwd, 20_000) : [basename(s.doc ?? '')]
  })
  ipcMain.handle('study:search', (_e, pageId: string, query: string) =>
    studySearch(studySession(pageId), query)
  )
  ipcMain.handle('study:open', (_e, pageId: string, rel: string) =>
    study.openDoc(studySession(pageId), rel)
  )
  ipcMain.handle('study:stat', (_e, pageId: string, rels: string[]) => {
    const s = studySession(pageId)
    return Object.fromEntries(
      rels.map((rel) => {
        try {
          return [rel, stamp(study.docPath(s, rel))]
        } catch {
          return [rel, null]
        }
      })
    )
  })
  ipcMain.handle('study:watch', (_e, pageId: string, on: boolean) => {
    studyWatchers.get(pageId)?.close()
    studyWatchers.delete(pageId)
    if (!on) return
    const s = studySession(pageId)
    let indexer = studyIndexers.get(pageId)
    if (!indexer) {
      const appId = s.id
      indexer = new StudyIndexer(
        () => registry.get(appId)!,
        (done, total) => send('study:indexing', { page: pageId, done, total })
      )
      studyIndexers.set(pageId, indexer)
    }
    // Catch up with what changed while the reader was hidden.
    indexer.scan()
    const idx = indexer
    studyWatchers.set(
      pageId,
      new StudyWatcher(studyRoot(s), s.cwd, (dirs, files) => {
        idx.changed(files)
        send('study:changed', { page: pageId, dirs, files } satisfies StudyChange)
      })
    )
  })
  ipcMain.handle('study:moved', (_e, pageId: string, from: string, to: string) => {
    const s = studySession(pageId)
    if (s.folder) study.moveAnnotations(resolveIn(s.folder, from), resolveIn(s.folder, to))
  })
  ipcMain.handle('study:open-external', async (_e, pageId: string, rel: string) => {
    const err = await openFileSafely(resolveIn(studyRoot(studySession(pageId)), rel))
    if (err) throw new Error(err)
  })
  ipcMain.handle('study:attach', async (_e, pageId: string, rel: string): Promise<Attachment> => {
    const path = study.docPath(studySession(pageId), rel)
    // A vector picture goes to the model as the PNG it draws, not as its XML source.
    if (!/\.svg$/i.test(path)) return readAttachment(path)
    const png = await renderSvg(path)
    return {
      kind: 'image',
      name: `${basename(path)}.png`,
      size: png.length,
      path,
      mediaType: 'image/png',
      data: png.toString('base64')
    }
  })
  ipcMain.handle('study:index', (_e, pageId: string, rel: string, texts: string[]) => {
    const s = studySession(pageId)
    study.writeIndex(s, rel, texts)
    if (!s.folder) registry.update(s.id, { pages: texts.length })
  })
  // Saved annotations change the file tree's marks: its folder is listed again (at most every 1.5 s).
  const marksDue = new Map<string, ReturnType<typeof setTimeout>>()
  ipcMain.handle('study:annotations', (_e, doc: string, a: StudyAnnotations) => {
    study.saveAnnotations(doc, a)
    for (const pageId of studyWatchers.keys()) {
      const s = pages.get(pageId) && pages.sessionOf(pages.get(pageId)!)
      if (!s?.folder || !inside(s.folder, doc)) continue
      const dir = relative(s.folder, dirname(doc)).split(/[\\/]/).filter(Boolean).join('/')
      const key = `${pageId}:${dir}`
      if (marksDue.has(key)) continue
      marksDue.set(
        key,
        setTimeout(() => {
          marksDue.delete(key)
          send('study:changed', { page: pageId, dirs: [dir], files: [] } satisfies StudyChange)
        }, 1500)
      )
    }
  })
  ipcMain.handle('study:translate', (_e, text: string) => study.translate(text))
  let reading = 0
  ipcMain.handle(
    'study:read',
    async (
      _e,
      pageId: string,
      rel: string,
      chunks: string[],
      full?: { from: number; to: number }
    ) => {
      const s = studySession(pageId)
      const run = ++reading
      const doc = basename(rel)
      const range =
        full && full.to > full.from ? `pages ${full.from}–${full.to}` : `page ${full?.from}`
      if (full)
        await rt.narrator.studyRemark(
          `[Study] The user asked you to read "${doc}" aloud to them, starting at page ${full.from}. Before you start, say one short line in character (you're about to read it to them). Output one line of JSON only.`,
          'happy'
        )
      if (run !== reading) return 0
      const read = await rt.narrator.readAloud(chunks, (index) =>
        send('avatar:event', { t: 'reading', page: pageId, index })
      )
      if (!full || !read || run !== reading) return read
      const text = chunks.slice(0, read).join('\n')
      void rt.narrator.studyRemark(
        `[Study] You just finished reading part of "${doc}" aloud to the user (${read === chunks.length ? `up to page ${full.to}` : 'they stopped you partway'}). Say one short line in character: a thought about what you read, or a gentle check-in. Excerpt of the end:\n${text.slice(-1200)}\nOutput one line of JSON only.`,
        'pensive'
      )
      // The summary takes a while; it lands in the session folder and her memory afterwards.
      void study
        .summarize(text)
        .then(({ summary, memo }) => {
          if (summary)
            appendFileSync(
              join(s.cwd, 'summary.md'),
              `\n## ${doc} · ${range} · ${new Date().toLocaleString()}\n\n${summary}\n`
            )
          if (memo) rt.memory.add('chloe', 'study', `I read "${doc}" (${range}) aloud: ${memo}`)
        })
        .catch((err) => console.error('[study] summary failed:', err))
      return read
    }
  )
  ipcMain.handle(
    'study:capture',
    async (_e, r: { x: number; y: number; width: number; height: number }) => {
      const rect = {
        x: Math.max(0, Math.round(r.x)),
        y: Math.max(0, Math.round(r.y)),
        width: Math.max(1, Math.round(r.width)),
        height: Math.max(1, Math.round(r.height))
      }
      const img = await mainWindow!.webContents.capturePage(rect)
      return img.toPNG().toString('base64')
    }
  )
  ipcMain.handle('study:stop', () => {
    reading++
    rt.narrator.hush()
  })
  ipcMain.handle(
    'study:export',
    async (_e, pageId: string, rel: string, withChat: boolean, folder?: boolean) => {
      const s = studySession(pageId)
      const all = !!folder && !!s.folder
      const md = await study.exportNotes(s, rel, withChat, all, studyModel(s))
      const stem = (all ? basename(s.folder!) : basename(rel || 'notes')).replace(/\.[^.]+$/, '')
      const res = await dialog.showSaveDialog(mainWindow!, {
        title: 'Export notes',
        defaultPath: join(s.cwd, `notes-${stem}.md`),
        filters: [{ name: 'Markdown', extensions: ['md'] }]
      })
      if (res.canceled || !res.filePath) return null
      writeFileSync(res.filePath, md)
      return res.filePath
    }
  )

  ipcMain.handle('app:pick-directory', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory'],
      defaultPath: cwd()
    })
    return res.canceled ? null : res.filePaths[0]
  })
  ipcMain.handle('app:pick-document', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Open a document to study',
      properties: ['openFile'],
      filters: [{ name: 'Documents, code, text and images', extensions: STUDY_EXTENSIONS }]
    })
    return res.canceled ? null : res.filePaths[0]
  })
  ipcMain.handle('app:default-cwd', () => cwd())

  // Files made in chat / study folders: listed, opened or saved elsewhere — only inside those.
  const sessionFile = (p: string): string => {
    const ok = registry.list().some((s) => ownedFolder(s.mode, s.cwd) && inside(s.cwd, p))
    if (!ok) throw new Error('Not a file of a chat or study session')
    return p
  }
  ipcMain.handle('files:list', (_e, pageId?: string) => {
    const s = pages.sessionOf(pages.pick(pageId))
    return ownedFolder(s.mode, s.cwd) ? listFiles(s.cwd) : []
  })
  ipcMain.handle('files:open', async (_e, p: string) => {
    const err = await openFileSafely(sessionFile(p))
    if (err) throw new Error(err)
  })
  ipcMain.handle('files:save-as', async (_e, p: string) => {
    const from = sessionFile(p)
    const res = await dialog.showSaveDialog(mainWindow!, {
      title: 'Save a copy',
      defaultPath: join(app.getPath('downloads'), basename(from))
    })
    if (res.canceled || !res.filePath) return null
    copyOut(from, res.filePath)
    return res.filePath
  })
  ipcMain.handle('app:character', () => characterInfo(rt.character))

  ipcMain.handle('settings:get', () => settings())
  ipcMain.handle('theme:dark', () => nativeTheme.shouldUseDarkColors)
  // Fires when themeSource changes and when the desktop switches its scheme.
  nativeTheme.on('updated', () => send('theme:dark', nativeTheme.shouldUseDarkColors))
  ipcMain.handle('settings:update', (_e, patch: SettingsPatch) => store.update(patch))
  ipcMain.handle('settings:default-prompt', () => DEFAULT_PROMPT_TEMPLATE)

  ipcMain.handle('characters:list', () => listCharacters())
  ipcMain.handle('characters:get', (_e, id: string) => getBundle(id))
  ipcMain.handle(
    'characters:save',
    (_e, id: string, data: { config?: Partial<CharacterConfig>; persona?: string }) => {
      saveCharacter(id, data)
      if (id === rt.character.id) reloadCharacter()
    }
  )
  ipcMain.handle('characters:candidates', (_e, id: string) => listVoiceCandidates(id))
  ipcMain.handle('characters:use-candidate', (_e, id: string, file: string) => {
    useVoiceCandidate(id, file)
    if (id === rt.character.id) reloadCharacter()
  })
  ipcMain.handle('voice:preview', (_e, line?: SpokenLine) =>
    rt.narrator.preview(
      line ?? { speech: 'Hello. This is how I sound now.', subtitle: '你好，這是我現在的聲音。' }
    )
  )

  /** The character a resumed chat was last handed to: its latest "[Speaker: …]" (none on old chats) */
  const lastSpeaker = (page: Page): string | undefined => {
    const events = page.history?.events ?? []
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.t === 'user') return speakerOf(e.text)
    }
    return undefined
  }

  ipcMain.handle(
    'claude:send',
    async (_e, text: string, attachments?: Attachment[], pageId?: string) => {
      const page = pages.pick(pageId)
      await pages.ensure(page)
      // Chat: tell her what music and background are on when that changed since the last message.
      if (pages.sessionOf(page).mode === 'chat' && !text.startsWith('/')) {
        const now = currentAmbience()
        if (now && page.ambience !== now) {
          page.ambience = now
          text = `[Now: ${now}]\n${text}`
        }
        // Memories that fit what was just said (found locally, nothing when none fit)
        const memo = rt.memory.relevantBlock(text.replace(/^\[Now: [^\]\n]*\]\n/, ''), 3)
        if (memo)
          text = `[Memory: ${memo
            .split('\n')
            .slice(1)
            .map((l) => l.replace(/^- /, ''))
            .join(' | ')
            .replace(/\]/g, ')')}]\n${text}`
        const learning = settings().chat.englishLearning
        if (learning) text = `[Learning: ${ENGLISH_LEARNING_NOTE}]\n${text}`
        else if (page.learning) text = `[Learning: ${ENGLISH_LEARNING_OFF_NOTE}]\n${text}`
        page.learning = learning
        // Which character answers: chats can pass between characters (shared/appPrefix.ts).
        const name = rt.character.config.name
        if (page.speaker === undefined)
          page.speaker = pages.sessionOf(page).claudeSessionId ? lastSpeaker(page) : name
        if (page.speaker !== name) text = `[Character: ${handoffNote(rt.character)}]\n${text}`
        page.speaker = name
        text = `[Speaker: ${name}]\n${text}`
      }
      return page.session.send(text, attachments)
    }
  )
  ipcMain.handle('chat:set-source', (_e, source: ChatSource | '', pageId?: string) =>
    pages.setSource(pageId, source)
  )
  ipcMain.handle('page:set-engine', async (_e, engine: WorkEngine | '', pageId?: string) => {
    await pages.setEngine(pageId, engine)
    limits.refresh(true)
  })
  ipcMain.handle('page:clear', async (_e, pageId?: string) => {
    await pages.clear(pageId, (s, id) => {
      cancelResume(id)
      limitResets.delete(id)
      transcripts.clear(s.id)
    })
    limits.refresh(true)
  })
  ipcMain.handle('claude:set-model', async (_e, model: string, pageId?: string) => {
    await pages.setModel(pageId, model)
    limits.refresh(true)
  })
  ipcMain.handle('claude:set-effort', (_e, effort: EffortLevel | '', pageId?: string) =>
    pages.setEffort(pageId, effort)
  )
  ipcMain.handle('claude:set-ultracode', (_e, on: boolean, pageId?: string) =>
    pages.setUltracode(pageId, on)
  )
  ipcMain.handle('claude:capabilities', () => pages.active()?.session.getCapabilities() ?? null)
  ipcMain.handle('attachments:pick', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile', 'multiSelections'],
      defaultPath: cwd()
    })
    return res.canceled ? [] : res.filePaths.map(readAttachment)
  })
  ipcMain.handle('attachments:read', (_e, path: string) => readAttachment(path))
  const dictation = new Dictation(settings, () => services.ensure('stt'))
  ipcMain.handle(
    'voice:transcribe',
    (_e, audio: ArrayBuffer, opts?: { raw?: boolean; beam?: number }) => {
      // English Learning Mode: the user's own words, mistakes included (no small-model clean-up).
      const learning =
        settings().chat.englishLearning &&
        !!pages.active() &&
        pages.sessionOf(pages.active()!).mode === 'chat'
      return dictation.transcribe(audio, learning ? { ...opts, raw: true } : opts)
    }
  )
  ipcMain.handle('voice:wake', (_e, audio: ArrayBuffer, lang: string, prompt: string) =>
    dictation.wakeCheck(audio, lang, prompt)
  )
  // The wake word keeps the microphone and Whisper ready: load STT at launch and when it's switched on.
  const wakeWanted = (): boolean => settings().dictation.enabled && settings().dictation.wake
  const prepareWake = async (): Promise<void> => {
    if (wakeWanted() && (await services.ensure('stt')))
      void fetch(`${settings().dictation.endpoint.replace(/\/$/, '')}/warmup`).catch(() => {})
  }
  void prepareWake()
  store.onChange((next, prev) => {
    // "No more Claude": Claude pages move to the default agent now (or back).
    if (next.claude.retired !== prev.claude.retired)
      void pages.reroute().then(() => limits.refresh(true))
    if (next.dictation.wake && !prev.dictation.wake) void prepareWake()
  })
  let talkWanted = false
  ipcMain.handle('voice:talk', async (_e, on: boolean) => {
    talkWanted = on
    rt.narrator.talkActive = on
    if (!on) return
    // Whisper loads on first use; load it now so the first utterance isn't slow.
    if (await services.ensure('stt'))
      void fetch(`${settings().dictation.endpoint.replace(/\/$/, '')}/warmup`).catch(() => {})
  })
  ipcMain.handle('voice:talk-wanted', () => talkWanted)
  ipcMain.handle('voice:hush', () => {
    speakingLines.clear()
    speaking('', false)
    rt.narrator.hush()
  })
  ipcMain.handle('voice:speech-done', (_e, id: string) => {
    speaking(id, false)
    rt.narrator.speechEnded(id)
  })
  ipcMain.handle('voice:vad', async (_e, pcm: ArrayBuffer): Promise<number[] | null> => {
    try {
      const res = await fetch(`${settings().dictation.endpoint.replace(/\/$/, '')}/vad`, {
        method: 'POST',
        body: Buffer.from(pcm),
        signal: AbortSignal.timeout(800)
      })
      if (!res.ok) return null
      return ((await res.json()) as { p: number[] }).p
    } catch {
      return null
    }
  })
  ipcMain.handle('voice:cue', (_e, key: TalkCue) => rt.narrator.cue(key))

  ipcMain.handle('ext:mcp-list', () => pages.active()?.session.listMcp() ?? [])
  ipcMain.handle('ext:mcp-toggle', (_e, name: string, enabled: boolean) =>
    pages.activeSession.toggleMcp(name, enabled)
  )
  ipcMain.handle('ext:mcp-reconnect', (_e, name: string) => pages.activeSession.reconnectMcp(name))
  ipcMain.handle('ext:mcp-add', async (_e, req: McpAddRequest) => {
    await ext.addMcp(cwd(), req)
    await pages.activeSession.restartInPlace()
  })
  ipcMain.handle('ext:mcp-remove', async (_e, name: string, scope?: string) => {
    await ext.removeMcp(cwd(), name, scope)
    await pages.activeSession.restartInPlace()
  })
  ipcMain.handle('ext:skills', () => ext.listSkills(cwd(), settings().extensions.disabledSkills))
  ipcMain.handle('ext:skill-create', (_e, name: string, description: string) =>
    ext.createSkill(name, description)
  )
  ipcMain.handle('ext:plugins', () => ext.listPlugins())
  ipcMain.handle('ext:plugin-enable', async (_e, id: string, enabled: boolean) => {
    ext.setPluginEnabled(id, enabled)
    await pages.activeSession.reloadPlugins()
  })
  ipcMain.handle('ext:apply', () => pages.activeSession.restartInPlace())
  ipcMain.handle('ext:memory-list', () => cfg.listMemory(cwd()))
  ipcMain.handle('ext:memory-read', (_e, p: string) => cfg.readMemory(cwd(), p))
  ipcMain.handle('ext:memory-write', (_e, p: string, text: string) =>
    cfg.writeMemory(cwd(), p, text)
  )
  ipcMain.handle('ext:memory-delete', (_e, p: string) => cfg.deleteMemory(cwd(), p))
  ipcMain.handle('ext:hooks-list', async () => ({
    hooks: await cfg.listHooks(cwd()),
    files: cfg.settingsFiles(cwd())
  }))
  ipcMain.handle('ext:hooks-save', (_e, entry: Omit<HookEntry, 'id'>, replaceId?: string) =>
    cfg.saveHook(cwd(), entry, replaceId)
  )
  ipcMain.handle('ext:hooks-delete', (_e, id: string) => cfg.deleteHook(cwd(), id))
  // Relative paths (links in Claude's replies) are taken from the active session's folder.
  ipcMain.handle('app:open-path', async (_e, p: string) => {
    const full = resolve(cwd(), p.replace(/^~(?=\/|$)/, homedir()))
    const err = await openFileSafely(full)
    if (err) throw new Error(err.includes(full) ? err : `${err} (${full})`)
  })

  // Git works on the active work page's project only: with no page (or a chat / study page)
  // cwd() would be the home folder or the app's own folder, never something to init or commit.
  const gitCwd = (): string => {
    const page = pages.active()
    const s = page ? pages.sessionOf(page) : null
    if (s?.mode !== 'work') throw new Error('Open a work page to use Git')
    return s.cwd
  }
  ipcMain.handle('git:status', (): Promise<GitStatus> => {
    const page = pages.active()
    const s = page ? pages.sessionOf(page) : null
    if (s?.mode !== 'work')
      return Promise.resolve({
        isRepo: false,
        cwd: '',
        ahead: 0,
        behind: 0,
        files: [],
        branches: [],
        remoteBranches: [],
        remotes: [],
        log: []
      })
    return git.status(s.cwd)
  })
  ipcMain.handle('git:stage', (_e, paths: string[]) => git.stage(gitCwd(), paths))
  ipcMain.handle('git:unstage', (_e, paths: string[]) => git.unstage(gitCwd(), paths))
  ipcMain.handle('git:checkout', (_e, branch: string) => git.checkout(gitCwd(), branch))
  ipcMain.handle('git:fetch', () => git.fetch(gitCwd()))
  ipcMain.handle('git:pull', () => git.pull(gitCwd()))
  ipcMain.handle('git:init', () => git.init(gitCwd()))
  ipcMain.handle('git:message', () => git.generateMessage(gitCwd(), settings().narrator.model))
  ipcMain.handle('git:commit', (_e, message: string, push: boolean) =>
    git.commitAndPush(gitCwd(), message, push)
  )
  ipcMain.handle('claude:limits', () => limits.get())

  ipcMain.handle('usage:history', (_e, count: number, unit?: UsageUnit) =>
    usage.history(count, unit === 'minute' ? 'minute' : unit === 'hour' ? 'hour' : 'day')
  )
  ipcMain.handle('claude:rewind', async (_e, req: RewindRequest) => {
    const res = await pages.activeSession.rewind(req)
    if (!req.dryRun && req.what !== 'code') {
      // She shouldn't remember (or comment on) the exchange that was taken back.
      if (req.text) rt.memory.forgetFrom(pages.sessionOf(pages.pick()).mode, req.text)
      rt.narrator.resetSummarizer()
    }
    return res
  })

  pet = new PetWindow({
    preload: preloadPath,
    ...(process.platform === 'linux' ? { icon } : {}),
    load: loadRenderer,
    size: () => settings().ui.pet,
    onChange: (open) => {
      if (open) mainWindow?.hide()
      else if (mainWindow && !mainWindow.isVisible()) {
        mainWindow.show()
        mainWindow.focus()
      }
      rt.narrator.petOpen = open
      send('pet:changed', open)
      updateTray()
    }
  })
  ipcMain.handle('pet:toggle', (_e, open?: boolean) => {
    if (open ?? !pet!.open) pet!.show()
    else showMain()
    return pet!.open
  })
  ipcMain.handle('pet:open', () => !!pet?.open)
  // The 3D stage is off and its WebGL context gone, but the GPU process keeps the memory it
  // pooled (about 350 MiB after the model was shown). Restarting it (Chromium relaunches it at
  // once) brings the app down to ~100 MiB of VRAM. Not while the pet window draws her.
  ipcMain.handle('gpu:release', () => {
    if (pet?.open || settings().ui.stage3d) return false
    const gpu = app.getAppMetrics().find((m) => m.type === 'GPU')
    if (!gpu) return false
    try {
      process.kill(gpu.pid, 'SIGKILL')
      return true
    } catch {
      return false
    }
  })

  // Reminders: ring in the window showing her, and she says what it's for.
  const timers = new TimerService(
    (list) => send('timers:changed', list),
    (t) => {
      send('avatar:event', { t: 'alarm', id: t.id, label: t.label })
      void rt.narrator.remind(t.label)
      const visible = [mainWindow, pet?.window].some((w) => w?.isVisible() && !w.isMinimized())
      if (!visible && Notification.isSupported())
        new Notification({
          title: `${rt.character.config.name} · ${t.label}`,
          body: "It's time."
        }).show()
    }
  )
  // The user's to-do list: Chloe comments when an item is added or finished, and clearing the
  // list is the mission-successful moment.
  const todos = new TodoService(
    (list) => send('todos:changed', list),
    (t, quiet) => {
      if (!quiet) void rt.narrator.todoAdded(t.text, todos.open().length)
    },
    (t, open, cleared, quiet) => {
      if (cleared && settings().ui.dbh.notices) send('avatar:event', { t: 'mission', ok: true })
      if (!quiet) void rt.narrator.todoDone(t.text, open.length, cleared)
    }
  )
  ipcMain.handle('todos:list', () => todos.list())
  ipcMain.handle('todos:add', (_e, text: string) => todos.add(text))
  ipcMain.handle('todos:toggle', (_e, id: string) => todos.toggle(id))
  ipcMain.handle('todos:reorder', (_e, ids: string[]) => todos.reorder(ids))
  ipcMain.handle('todos:rename', (_e, id: string, text: string) => todos.rename(id, text))
  ipcMain.handle('todos:remove', (_e, id: string) => todos.remove(id))
  ipcMain.handle('todos:clear-done', () => todos.clearDone())
  ipcMain.handle('timers:list', () => timers.list())
  ipcMain.handle('timers:add', (_e, req: { label: string; minutes?: number; at?: number }) =>
    timers.add(req)
  )
  ipcMain.handle('timers:cancel', (_e, id: string) => timers.cancel(id))
  ipcMain.handle('timers:snooze', (_e, id: string, minutes: number) => timers.snooze(id, minutes))

  // Music: main keeps the queue, the main window's player plays it (it keeps playing while the
  // window is hidden for pet mode). Chloe drives the same player through her avatar tools.
  const music = new MusicService(
    settings,
    (patch) => store.update({ music: patch }),
    (st) => send('music:state', st)
  )
  protocol.handle('music', (req) => music.serve(req))
  // The 3D scans, kept here so her scene tool and the ambience line can name them.
  let splatList: SplatScene[] = []
  const refreshSplats = async (): Promise<SplatScene[]> => {
    splatList = await splats.list()
    send('scenes:list', splatList)
    return splatList
  }
  void refreshSplats()
  const setScene = async (id: SceneId): Promise<void> => {
    if (!isSceneId(id)) throw new Error(`Unknown scene: ${id}`)
    if (isSplatScene(id) && !(await splats.exists(id)))
      throw new Error(`There is no 3D scan called ${id.slice(6)}`)
    store.update({ ui: { scene: id } })
  }
  // What is playing and which background is behind her: part of what she knows when she talks.
  currentAmbience = (): string => {
    const s = music.state()
    const scene = sceneName(settings().ui.scene, splatList)
    const t = s.track
    const where = t?.folder ? t.folder.split('/').map(folderName).join(' / ') : t?.category
    const playing = t
      ? `${s.playing ? 'Playing' : 'Paused'} "${t.title}"${where ? ` (${where})` : ''}`
      : 'No music'
    return `${playing} · Background: ${scene}`
  }
  /** Ask the interface to do something (panels and pages go to the full window, which comes back from pet mode) */
  const uiAction = (a: UiAction): void => {
    const toPet =
      a.t === 'pet' ||
      a.t === 'talk' ||
      a.t === 'interrupt' ||
      (a.t === 'panel' && a.panel === 'timers')
    if (!toPet && pet?.open) showMain()
    const target = toPet ? (pet?.window ?? mainWindow) : mainWindow
    target?.webContents.send('ui:action', a)
  }
  /** What the app knows about itself, for Chloe's app_status */
  const appStatus = async (what: string): Promise<string> => {
    const all = what === 'all'
    const out: string[] = []
    if (all || what === 'usage') {
      const l = limits.get()
      const pct = (w: typeof l.fiveHour): string =>
        w ? `${Math.round(w.utilization * 100)}%` : 'unknown'
      const day = new Date()
      day.setHours(0, 0, 0, 0)
      const t = await usage.totals(day.getTime())
      out.push(
        `Usage: plan 5-hour window ${pct(l.fiveHour)}, week ${pct(l.week)}. Today: ${t.turns} turns, about $${t.costUsd.toFixed(2)}.`
      )
    }
    if (all || what === 'git') {
      try {
        const g = await git.status(gitCwd())
        out.push(
          g.isRepo
            ? `Git (${g.cwd.split('/').pop()}): branch ${g.branch ?? '?'}, ${g.files.length} changed files, ${g.ahead} ahead / ${g.behind} behind.`
            : 'Git: the active work page is not a repository.'
        )
      } catch (err) {
        out.push(`Git: ${err instanceof Error ? err.message : String(err)}.`)
      }
    }
    if (all || what === 'pages') {
      const { tabs, activeId } = pages.list()
      out.push(
        tabs.length
          ? `Pages: ${tabs.map((t, i) => `${i + 1}. ${t.name} (${t.mode}${t.id === activeId ? ', current' : ''})`).join('; ')}.`
          : 'Pages: none open.'
      )
    }
    if (all || what === 'reminders') {
      const l = timers.list()
      out.push(
        l.length
          ? `Reminders: ${l.map((t) => `${t.label} at ${new Date(t.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`).join('; ')}.`
          : 'Reminders: none.'
      )
    }
    if (all || what === 'todos') {
      const open = todos.open()
      out.push(
        open.length
          ? `To-do (${open.length} open): ${open.map((t) => t.text).join('; ')}.`
          : 'To-do: nothing open.'
      )
    }
    return out.join('\n')
  }
  provideAvatarTools({
    music,
    setScene,
    scene: () => settings().ui.scene,
    splats: () => splatList,
    todos,
    timers,
    control: {
      ui: uiAction,
      tabs: () => pages.list(),
      applySetting: (patch) => void store.update(patch as SettingsPatch),
      status: appStatus
    },
    remember: (fact) => rt.memory.remember(fact)
  })
  ipcMain.handle('music:library', () => music.library())
  ipcMain.handle('music:search', (_e, q: string) => music.search(q, 20))
  ipcMain.handle(
    'music:play',
    (
      _e,
      req: { track?: string; query?: string; category?: string; folder?: string; mode?: MusicMode }
    ) => music.play(req)
  )
  ipcMain.handle('music:control', (_e, action: MusicAction) => music.control(action))
  ipcMain.handle('music:set-mode', (_e, mode: MusicMode) => music.setMode(mode))
  ipcMain.handle('music:state', () => music.state())
  ipcMain.handle('music:ended', (_e, failed?: boolean) => music.ended(failed))
  ipcMain.handle('music:pick-folder', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Music library folder',
      defaultPath: music.folder,
      properties: ['openDirectory', 'createDirectory']
    })
    const dir = res.canceled ? null : res.filePaths[0]
    if (dir) store.update({ music: { folder: dir } })
    return dir
  })
  ipcMain.handle('music:open-folder', async () => {
    await shell.openPath(music.ensureFolder())
  })
  ipcMain.handle('scene:set', (_e, id: SceneId) => setScene(id))
  ipcMain.handle('scenes:list', () => refreshSplats())
  ipcMain.handle('scenes:import', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import a 3D scan (Gaussian splats)',
      properties: ['openFile'],
      filters: [{ name: 'Gaussian splats', extensions: [...SPLAT_EXTS, 'zip'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const scene = await splats.import(res.filePaths[0])
    await refreshSplats()
    return scene
  })
  ipcMain.handle('scenes:meta', (_e, id: SplatSceneId) => splats.meta(id))
  ipcMain.handle('scenes:update', async (_e, id: SplatSceneId, patch: Partial<SplatMeta>) => {
    await splats.update(id, patch)
    await refreshSplats()
  })
  ipcMain.handle('scenes:thumb', async (_e, id: SplatSceneId, jpeg: Uint8Array) => {
    await splats.saveThumb(id, jpeg)
    await refreshSplats()
  })
  ipcMain.handle('scenes:remove', async (_e, id: SplatSceneId) => {
    if (settings().ui.scene === id) store.update({ ui: { scene: 'window-light' } })
    await splats.remove(id)
    await refreshSplats()
  })
  ipcMain.handle('scenes:open-folder', async () => {
    mkdirSync(splats.root, { recursive: true })
    await shell.openPath(splats.root)
  })

  ipcMain.handle('memory:get', () => rt.memory.get())
  ipcMain.handle('memory:save-facts', (_e, facts: string[]) => {
    rt.memory.saveFacts(facts)
    return rt.memory.get()
  })
  ipcMain.handle('memory:forget-episode', (_e, id: string) => {
    rt.memory.forgetEpisode(id)
    return rt.memory.get()
  })
  ipcMain.handle('memory:save-opinions', (_e, opinions: string[]) => {
    rt.memory.saveOpinions(opinions)
    return rt.memory.get()
  })
  ipcMain.handle('memory:consolidate', async () => {
    await rt.memory.consolidate(true)
    return rt.memory.get()
  })
  ipcMain.handle('memory:clear', (_e, what: 'recent' | 'all') => {
    rt.memory.clear(what)
    return rt.memory.get()
  })
  ipcMain.handle('services:status', () => services.list())
  ipcMain.handle('llm:key-status', () => keyStatus())
  ipcMain.handle('llm:set-key', (_e, key: string) => setKey(String(key ?? '')))
  ipcMain.handle('llm:models', async () => {
    try {
      return await geminiModels()
    } catch (err) {
      throw new Error((err as Error).message)
    }
  })
  ipcMain.handle('llm:test', () => testGemini())
  ipcMain.handle(
    'services:control',
    async (_e, name: ServiceName, action: 'start' | 'stop' | 'restart') => {
      if (action === 'stop') services.stop(name)
      else if (action === 'restart') await services.restart(name)
      else await services.start(name)
    }
  )
  ipcMain.handle('services:logs', (_e, name: ServiceName) => services.logs(name))
  // One switch for both voice services (the status readout, bottom left).
  ipcMain.handle('services:voice', async (_e, on: boolean) => {
    store.update({ services: { voiceOff: !on } })
    if (on) await Promise.all([services.start('tts'), services.start('stt')])
    else {
      rt.narrator.hush()
      await Promise.all([services.stopAndWait('tts'), services.stopAndWait('stt')])
    }
  })

  // Claude Code sessions not in the app yet (e.g. started in a terminal): importable into Work.
  ipcMain.handle('sessions:importable', async () => {
    const known = new Set(registry.list().map((s) => s.claudeSessionId))
    const owned = (dir: string): boolean =>
      registry.list().some((s) => s.mode !== 'work' && s.cwd === dir)
    return (await listClaudeSessions()).filter((s) => !known.has(s.id) && !owned(s.cwd))
  })
  ipcMain.handle('sessions:list', () => registry.list())
  ipcMain.handle('sessions:create', async (_e, req: NewSessionRequest) => {
    const id = await pages.create(req)
    limits.refresh(true)
    return id
  })
  ipcMain.handle('sessions:open', async (_e, id: string) => {
    const tabId = await pages.open(id)
    limits.refresh(true)
    return tabId
  })
  ipcMain.handle('sessions:rename', (_e, id: string, name: string) => pages.rename(id, name))
  ipcMain.handle('sessions:delete', (_e, id: string) => pages.remove(id))
  ipcMain.handle('tabs:list', () => pages.list())
  ipcMain.handle('tabs:history', (_e, id: string) => pages.replay(id))
  ipcMain.handle('tabs:close', (_e, id: string) => pages.close(id))
  ipcMain.handle('tabs:activate', async (_e, id: string) => {
    await pages.activate(id)
    limits.refresh(true)
  })
  ipcMain.handle('tabs:reorder', (_e, ids: string[]) => pages.reorder(ids))
  ipcMain.handle('claude:open-terminal', async (_e, pageId?: string) => {
    const page = pages.pick(pageId)
    const s = pages.sessionOf(page)
    if (s.mode !== 'work') throw new Error('Only work pages open in a terminal')
    const engine = pages.engineOf(s)
    if (engine !== 'claude' && engine !== 'agy')
      throw new Error('Only Antigravity and Claude Code pages continue in a terminal')
    if (page.session.working) throw new Error('The agent is working; wait for this turn to finish')
    const id =
      engine === 'agy'
        ? (page.session.sessionId ?? s.acpSessions?.agy)
        : (page.session.sessionId ?? s.claudeSessionId)
    const bin = engine === 'agy' ? agentCommand('agy', settings().agents.agy) : claudeCli()
    const term = openTerminal(s.cwd, [bin, ...(id ? ['--resume', id] : [])])
    // Two CLIs on one conversation would fork it: the app steps back until the next message.
    if (id) await pages.release(page)
    return term
  })
  ipcMain.handle('claude:set-remote', async (_e, on: boolean, pageId?: string) => {
    await pages.setRemote(pages.pick(pageId), on)
  })

  ipcMain.handle('claude:auto-resume', (_e, on: boolean, pageId?: string) => {
    const page = pages.pick(pageId)
    if (!on) {
      resumeOptOut.add(page.id)
      cancelResume(page.id)
      return
    }
    resumeOptOut.delete(page.id)
    scheduleResume(page.id, limitResets.get(page.id) ?? null)
    rt.narrator.limitLine('limitAuto')
  })

  ipcMain.handle('claude:interrupt', async (_e, pageId?: string) => {
    const page = pages.pick(pageId)
    rt.narrator.onInterrupt(page.id)
    await page.session.interrupt()
  })
  ipcMain.handle('claude:set-mode', (_e, mode: PermissionMode) =>
    pages.activeSession.setPermissionMode(mode)
  )
  ipcMain.handle(
    'claude:permission',
    (_e, reqId: string, decision: PermissionDecision, extra?: PermissionExtra) => {
      rt.narrator.touch()
      pages.findPending(reqId)?.respondPermission(reqId, decision, extra)
    }
  )

  // Closing: the shutdown screen and her goodbye first (at most a few seconds), then quit.
  let leaving: 'no' | 'saying' | 'go' = 'no'
  const shutdown = (): void => {
    if (leaving !== 'no') return
    leaving = 'saying'
    send('avatar:event', { t: 'shutdown' })
    void Promise.race([rt.narrator.farewell(), new Promise((r) => setTimeout(r, 5000))]).then(
      () => {
        leaving = 'go'
        app.quit()
      }
    )
  }
  app.on('before-quit', (e) => {
    if (leaving === 'no' && settings().ui.dbh.boot && mainWindow) {
      e.preventDefault()
      shutdown()
      return
    }
    if (leaving === 'saying') {
      // Asked again while saying goodbye: go now.
      leaving = 'go'
    }
  })

  app.on('before-quit', () => {
    if (leaving === 'saying') return
    services.dispose()
    limits.dispose()
    timers.dispose()
    dictation.dispose()
    rt.dispose()
    releaseAllLocal(settings().local.endpoint)
    stopLlmHelpers()
    void pages.stopAll()
  })

  // --- DBH touches: boot, greeting, questionnaire, chapters, budget -------------------------

  let markBootDone: () => void = () => undefined
  const bootDone = new Promise<void>((r) => {
    markBootDone = r
    // Boot screen off (or the renderer never reports): don't hold the greeting back.
    setTimeout(r, settings().ui.dbh.boot ? 14_000 : 0)
  })
  ipcMain.handle('app:boot-done', () => markBootDone())
  // Her opening line is written and voiced while the boot screen plays (greetingIsReady); the
  // boot screen waits for it (up to its own limit) so she can speak the moment it fades.
  let greetingIsReady = false
  ipcMain.handle('app:greeting-ready', () => greetingIsReady)

  let pendingQuestion: Question | null = null

  const buildBriefing = async (): Promise<Briefing> => {
    const start = dayStart()
    const y = await usage.totals(start - 86_400_000, start)
    const work = [
      ...new Map(
        registry
          .list()
          .filter((x) => x.mode === 'work')
          .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
          .map((x) => [x.cwd, x] as const)
      ).values()
    ].slice(0, 4)
    // Only what other people pushed that is not pulled yet; quiet when there is none.
    const incoming = (
      await Promise.all(
        work.map(async (x) => ({ project: x.name, commits: await git.incoming(x.cwd) }))
      )
    ).filter((p) => p.commits.length)
    return {
      date: today(),
      yesterday: {
        turns: y.turns,
        costUsd: y.costUsd,
        inputTokens: y.inputTokens,
        outputTokens: y.outputTokens
      },
      incoming,
      todos: {
        open: todos.open().map((t) => t.text),
        done: todos.doneSince(start - 86_400_000, start).map((t) => t.text)
      }
    }
  }

  /** Today's question while one is due (and none is open); marks it asked. */
  const takeQuestion = (): Question | null => {
    if (!rt.bond.questionDue() || pendingQuestion) return null
    const answered = new Set(rt.bond.get().answers.map((a) => a.id))
    const lastKind = QUESTIONS.find((q) => q.id === rt.bond.get().answers.at(-1)?.id)?.kind
    const q = nextQuestion(answered, lastKind)
    if (!q) return null
    rt.bond.questionAsked()
    return q
  }
  attachQuestions = (): void =>
    rt.narrator.setQuestionSource({
      take: takeQuestion,
      show: (q) => {
        pendingQuestion = q
        send('avatar:event', { t: 'question', question: q })
      }
    })
  attachQuestions()

  /**
   * The briefing: card, spoken highlights, then the weather and news once they are in.
   * `daily` marks today's briefing as done (the automatic one); a manual run leaves it alone.
   */
  const prepareBriefing = async (
    voiceReady: Promise<unknown>,
    daily: boolean
  ): Promise<() => Promise<void>> => {
    // Weather and news take a while: they load while the boot screen plays and the card shows.
    const feed = fetchBriefingFeed().catch((err) => {
      console.error('[briefing] feed failed:', err)
      return null
    })
    const b = await buildBriefing()
    const ready = await rt.narrator.prepareBriefing(b, voiceReady)
    return async () => {
      if (daily) rt.bond.briefed()
      send('avatar:event', { t: 'briefing', briefing: b })
      void feed.then((f) => send('avatar:event', { t: 'briefing-feed', feed: f }))
      await ready?.play()
      const f = await feed
      if (f) await rt.narrator.briefingFeedRemark(f)
    }
  }

  let briefingRunning = false
  ipcMain.handle('briefing:run', async () => {
    if (briefingRunning) return
    briefingRunning = true
    try {
      await (
        await prepareBriefing(Promise.resolve(), false)
      )()
    } finally {
      briefingRunning = false
    }
  })

  /** The first moments after launch: briefing (first open of the day) or welcome. The daily question comes later, in an idle moment. */
  const prepareGreeting = async (voiceReady: Promise<unknown>): Promise<() => Promise<void>> => {
    rt.bond.opened()
    if (rt.bond.briefingDue() && settings().narrator.enabled && settings().narrator.speakOn.welcome)
      return prepareBriefing(voiceReady, true)
    const ready = await rt.narrator.prepareWelcome(await usage.lastTurnAt(), voiceReady)
    return async () => void (await ready?.play())
  }

  ipcMain.handle('question:answer', async (_e, id: string, answer: string | null) => {
    const q = pendingQuestion?.id === id ? pendingQuestion : QUESTIONS.find((x) => x.id === id)
    pendingQuestion = null
    send('avatar:event', { t: 'question', question: null })
    if (!q || !answer?.trim()) return
    const a = answer.trim().slice(0, 1000)
    rt.bond.answered({ id: q.id, q: q.q, zh: q.zh, a, ts: Date.now() })
    rt.memory.add('user', 'chat', `(Answering your questionnaire: "${q.q}") ${a}`)
    rt.bond.nudgeRelationship(3, 'answered your question')
    if (q.kind !== 'life')
      void judgeAnswer(q.q, a)
        .then((stance) => stance !== null && rt.bond.answeredStance(stance))
        .catch((err) => console.error('[bond] answer stance failed:', err))
    await rt.narrator.questionAnswered(q, a)
  })
  ipcMain.handle('bond:get', () => rt.bond.get())
  ipcMain.handle('bond:reset', (_e, what: 'relationship' | 'instability' | 'answers') => {
    rt.bond.reset(what)
    return rt.bond.get()
  })
  ipcMain.handle('bond:forget-answer', (_e, id: string) => {
    rt.bond.forgetAnswer(id)
    return rt.bond.get()
  })

  /** The Objective (top right) is the user's request in a few English words, written by Haiku. */
  const objectiveSeq = new Map<string, number>()
  const summarizeObjective = async (pageId: string, text: string): Promise<void> => {
    const raw = text
      .replace(/^\[Reading:[^\n]*\]\s*/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!raw) return
    const seq = (objectiveSeq.get(pageId) ?? 0) + 1
    objectiveSeq.set(pageId, seq)
    let out = ''
    try {
      out = await askOnce(
        'You write the "Objective" line of a game HUD. Reply with only a short English objective for the request in <<< >>>: imperative, at most 6 words (under 40 characters), no quotes, no trailing punctuation. Translate if the request is not English; never answer the request.',
        `<<<${raw.slice(0, 800)}>>>`,
        'claude-haiku-5-5',
        'narrator'
      )
    } catch (err) {
      console.error('[objective] summary failed:', err)
    }
    const line = out
      .split('\n')[0]
      .replace(/[<>]/g, '')
      .replace(/^["'“]+|["'”.。]+$/g, '')
      .trim()
    // A newer request came in meanwhile: its summary wins.
    if (objectiveSeq.get(pageId) !== seq) return
    send('claude:event', { t: 'objective', text: (line || raw).slice(0, 48) }, pageId)
  }

  /** A new work session's first message: give it a DBH-style chapter title and show the card. */
  /** A chat message that talks about what she is: Haiku judges how it regards her. */
  const judgeRegard = async (text: string): Promise<void> => {
    if (!worthJudging(text)) return
    try {
      const r = await judgeMessage(text, rt.character.config.name)
      if (r) rt.bond.regarded(r.stance, r.dismissive)
    } catch (err) {
      console.error('[bond] regard failed:', err)
    }
  }

  const openChapter = async (appId: string, text: string): Promise<void> => {
    const s = registry.get(appId)
    if (!s) return
    registry.update(appId, { chapter: s.name })
    let title = s.name
    try {
      const out = await askOnce(
        'You name chapters like the game Detroit: Become Human ("The Hostage", "Partners", "Broken", "Waiting for Hank"). Reply with only a chapter title of 1 to 3 English words for the task in <<< >>>, Title Case, no quotes or punctuation.',
        `<<<${text.slice(0, 600)}>>>`,
        'claude-haiku-5-5',
        'narrator'
      )
      const t = out
        .split('\n')[0]
        .replace(/["'.<>]/g, '')
        .trim()
      if (t && t.length <= 40) title = t
    } catch (err) {
      console.error('[chapter] title failed:', err)
    }
    registry.update(appId, { chapter: title })
    send('tabs:changed', pages.list())
    if (settings().ui.dbh.chapterCards)
      send('avatar:event', {
        t: 'chapter',
        title,
        place: s.cwd.split('/').pop() || s.cwd,
        at: Date.now()
      })
  }

  /** Spending against the daily / weekly limits: one alert per day / week, at 80 % or past it. */
  const checkBudget = async (): Promise<void> => {
    const b = settings().budget
    const now = new Date()
    const day = new Date(now)
    day.setHours(0, 0, 0, 0)
    const week = new Date(day)
    week.setDate(week.getDate() - ((week.getDay() + 6) % 7))
    const nextWeek = new Date(week)
    nextWeek.setDate(nextWeek.getDate() + 7)
    for (const [limit, since, until, name] of [
      [b.dailyUsd, day.getTime(), day.getTime() + 86_400_000, 'today'],
      [b.weeklyUsd, week.getTime(), nextWeek.getTime(), 'this week']
    ] as const) {
      if (!limit) continue
      const spent = (await usage.totals(since)).costUsd
      const ratio = spent / limit
      const level = ratio >= 1 ? 'over' : ratio >= 0.8 ? 'near' : null
      if (!level || !rt.bond.alertOncePer(`spend-${name}`, until)) continue
      budgetAlert(
        level === 'over',
        `Spending ${name}: $${spent.toFixed(2)} of $${limit.toFixed(2)}.`
      )
    }
  }

  /** Plan usage windows: one alert per window (at the threshold, or past it if first seen then). */
  const checkPlanUsage = (five: LimitWindow | null, week: LimitWindow | null): void => {
    const b = settings().budget
    for (const [w, pct, name, span] of [
      [five, b.fiveHourPct, '5-hour', 5 * 3_600_000],
      [week, b.weekPct, 'weekly', 7 * 86_400_000]
    ] as const) {
      if (!w || !pct) continue
      const level = w.utilization >= 1 ? 'over' : w.utilization >= pct / 100 ? 'near' : null
      const reset = w.resetsAt ? Date.parse(w.resetsAt) : NaN
      const until = Number.isFinite(reset) && reset > Date.now() ? reset : Date.now() + span
      if (!level || !rt.bond.alertOncePer(`plan-${name}`, until)) continue
      budgetAlert(
        level === 'over',
        `The ${name} plan usage is at ${Math.round(w.utilization * 100)}%.`
      )
    }
  }

  const budgetAlert = (over: boolean, what: string): void => {
    send('app:budget', { over, what })
    void rt.narrator.budgetWarning(what, over)
  }

  createWindow()
  // Closing the main window also says goodbye first (the shutdown screen, then quit).
  mainWindow!.on('close', (e) => {
    if (leaving === 'go' || !settings().ui.dbh.boot) return
    e.preventDefault()
    shutdown()
  })
  // Ctrl+W closes the active tab, not the window (the default menu binds it to Close).
  mainWindow?.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.shift) return
    if (input.key.toLowerCase() !== 'w') return
    event.preventDefault()
    send('app:close-tab')
  })
  tray = new Tray(icon)
  tray.setToolTip(APP_NAME)
  tray.on('click', showMain)
  updateTray()
  const servicesReady = services.init()
  // Greet like the game's main menu: the morning briefing on the first open of the day, else a
  // welcome. The line is written and voiced while the boot screen plays; it is said the moment
  // the boot screen is done, so there is hardly a pause between the model appearing and her voice.
  mainWindow!.webContents.once('did-finish-load', () => {
    const prepared = prepareGreeting(servicesReady).catch((err) => {
      console.error('[greeting] could not prepare:', err)
      return async () => undefined
    })
    void prepared.then(() => (greetingIsReady = true))
    void Promise.all([prepared, bootDone])
      .then(
        ([deliver]) => new Promise<() => Promise<void>>((r) => setTimeout(() => r(deliver), 150))
      )
      .then((deliver) => deliver())
  })
  // Once: fill the usage history with the turns from before the app kept it (from transcripts).
  mainWindow!.webContents.once('did-finish-load', () =>
    setTimeout(
      () =>
        void usage
          .backfill()
          .then((n) => n && console.log(`[usage] backfilled ${n} turns from transcripts`)),
      15_000
    )
  )
  // Once a day, a little while after opening: she writes her diary and revises her views.
  mainWindow!.webContents.once('did-finish-load', () =>
    setTimeout(() => void rt.memory.writeDiary(), 60_000)
  )
  // Reminders that came due while the app was closed ring once the window is up.
  mainWindow!.webContents.once('did-finish-load', () => timers.start())
  // Start the CLI right away so models and slash commands are known before the first prompt.
  void pages.init()
  // Claude Code updates itself (new models, new aliases): every 10 minutes, idle pages whose CLI
  // is older than the installed one restart in place (same conversation) to pick it up, and the
  // model pickers refresh from the new CLI. Busy pages or ones waiting on a permission go later.
  setInterval(() => {
    for (const page of pages.all())
      if (page.session.outdated)
        void page.session
          .restartInPlace()
          .then(() => console.log(`[claude] page ${page.id} moved to the updated Claude Code`))
          .catch((err) => console.error('[claude] restart for the update failed:', err))
  }, 10 * 60_000)

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
