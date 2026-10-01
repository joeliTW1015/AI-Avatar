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
  session as electronSession
} from 'electron'
import { join, normalize, relative, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { PetWindow } from './pet'
import { WorkTabs, projectName } from './claude/workTabs'
import type {
  AppSettings,
  Attachment,
  AvatarEvent,
  CharacterConfig,
  ClaudeEvent,
  EffortLevel,
  HookEntry,
  McpAddRequest,
  PermissionDecision,
  PermissionExtra,
  PermissionMode,
  MemoryState,
  RewindRequest,
  TabsState,
  ServiceName,
  ServiceState,
  SessionMode,
  SettingsPatch,
  SpokenLine
} from '../shared/types'
import { readAttachment } from './claude/attachments'
import * as ext from './extensions'
import * as cfg from './claudeConfig'
import * as git from './git'
import { Dictation } from './voice/dictation'
import { ClaudeSession } from './claude/session'
import {
  characterInfo,
  charactersRoot,
  getBundle,
  listCharacters,
  listVoiceCandidates,
  loadCharacter,
  saveCharacter,
  useVoiceCandidate,
  type Character
} from './character'
import { Narrator } from './narrator/narrator'
import { DEFAULT_PROMPT_TEMPLATE, SettingsStore } from './settings'
import { GptSovitsTts } from './tts/gptSovits'
import { ServiceManager } from './services'
import { UsageLog } from './usageLog'
import { setHelperUsageSink } from './claude/helperUsage'
import { ChloeMemory } from './memory'
import { formatDuration } from '../shared/format'
import { LimitsTracker } from './claude/limits'
import { CHAT_DIR, NEEDS_TOOLS, chatSystemPrompt, resetChatWorkspace } from './chat'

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
  }
])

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
    ClaudeEvent | AvatarEvent | AppSettings | ServiceState[] | MemoryState | TabsState | boolean,
  src?: SessionMode,
  /** The work tab a Claude event came from */
  tab?: string
): void {
  if (channel === 'avatar:event') {
    ;(pet?.window ?? mainWindow)?.webContents.send(channel, payload, src)
    return
  }
  for (const win of [mainWindow, pet?.window]) win?.webContents.send(channel, payload, src, tab)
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
      { label: 'Show AI Avatar', click: showMain },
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
  const first = [i.command, i.file_path, i.notebook_path, i.url, i.query, ev.title].find(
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

  constructor(id: string, settings: () => AppSettings) {
    this.character = loadCharacter(id)
    this.memory = new ChloeMemory(this.character.id, settings, (state, contextChanged) => {
      send('memory:changed', state)
      // The narrator's system prompt embeds the long-term memory; rebuild it.
      if (contextChanged) this.narrator.resetSummarizer()
    })
    this.tts = new GptSovitsTts(this.character, settings, (ok, detail) =>
      send('avatar:event', { t: 'tts-status', ok, detail })
    )
    this.narrator = new Narrator(
      this.character,
      this.tts,
      settings,
      (ev) => send('avatar:event', ev),
      // The pet is there to keep the user company, so she may talk while it is open.
      () => !!mainWindow?.isFocused() || !!pet?.open,
      this.memory
    )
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
    backgroundColor: '#eef1f4',
    autoHideMenuBar: true,
    title: 'AI Avatar',
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: preloadPath,
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('focus', () => mainWindow?.flashFrame(false))
  mainWindow.on('closed', () => (mainWindow = null))

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  loadRenderer(mainWindow)
}

// No video is ever decoded or encoded here. Without this, Chromium probes VA-API at every launch
// and logs "vaInitialize failed" on machines without a working VA-API driver (harmless but noisy).
app.commandLine.appendSwitch('disable-accelerated-video-decode')
app.commandLine.appendSwitch('disable-accelerated-video-encode')

app.whenReady().then(() => {
  electronApp.setAppUserModelId('dev.ai-avatar')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  const root = charactersRoot()
  protocol.handle('avatar', async (req) => {
    const url = new URL(req.url)
    const file = join(root, normalize(decodeURIComponent(url.pathname)))
    const r = relative(root, file)
    if (r.startsWith('..') || isAbsolute(r)) return new Response('Forbidden', { status: 403 })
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
  const defaultCwd = settings().claude.defaultCwd || process.env.AVATAR_CWD || homedir()

  let rt = new Runtime(settings().character, settings)
  const services = new ServiceManager(settings, (all, changed) => {
    send('services:event', all)
    // The warmup at startup failed while the server was down; redo it now that it answers.
    if (changed.name === 'tts' && (changed.status === 'ready' || changed.status === 'external')) {
      rt.tts.clearCache()
      rt.warmup()
    }
  })
  const reloadCharacter = (): void => {
    rt.dispose()
    rt = new Runtime(settings().character, settings)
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
        void services.start('stt')
    }
    if (JSON.stringify(next.ui.pet) !== JSON.stringify(prev.ui.pet)) pet?.resize()
    send('settings:changed', next)
  })

  const usage = new UsageLog()
  setHelperUsageSink((u) => usage.recordHelper(u))
  // Plan usage meters: one tracker fed by every session (work tabs and chat).
  const limits = new LimitsTracker(
    () => [...tabs.all().map((t) => t.session), chat],
    (l) => {
      send('claude:event', { t: 'limits', ...l }, 'work')
      usage.recordLimits(l.fiveHour, l.week)
    }
  )
  // Chat mode: Claude Code speaking as the avatar, in a scratch folder. It starts light (its own
  // prompt, no tools) and becomes a full Claude Code session the first time a message needs tools;
  // the transcript is kept so the upgrade can resume it (chat sessions are hidden from Sessions).
  let chatFull = false
  let chatEscalate = false
  let lastChatText = ''
  const chat = new ClaudeSession(settings, {
    appendSystemPrompt: () => chatSystemPrompt(rt.character, settings(), rt.memory.promptBlock()),
    light: () =>
      chatFull ? null : chatSystemPrompt(rt.character, settings(), rt.memory.promptBlock(), true),
    permissionMode: 'acceptEdits',
    persistSession: true,
    model: () => settings().chat.model,
    effort: () => settings().chat.effort
  })
  const ensureChat = async (): Promise<void> => {
    if (chat.running) return
    resetChatWorkspace()
    await chat.start({ cwd: CHAT_DIR })
  }
  chat.on((ev) => {
    if (limits.observe(ev)) return
    send('claude:event', ev, 'chat')
    rt.narrator.handleChat(ev)
    if (ev.t === 'user') lastChatText = ev.text
    if (ev.t === 'text' && !chatFull && ev.text.trim() === NEEDS_TOOLS) chatEscalate = true
    if (ev.t === 'result') {
      usage.recordTurn(ev, CHAT_DIR, chat.sessionId)
      if (chatEscalate) {
        // Upgrade to a full session (same conversation) and ask again.
        chatEscalate = false
        chatFull = true
        const resume = chat.sessionId ?? undefined
        void chat
          .start({ cwd: CHAT_DIR, resume })
          .then(() => chat.send(`(Your tools are available now.) ${lastChatText}`, [], false))
          .catch((err) => console.error('[chat] upgrade failed:', err))
      }
    }
    if (ev.t === 'permission-request' && settings().ui.notifications.permission)
      notify(`${rt.character.config.name} · Approval needed: ${ev.toolName}`, requestSummary(ev))
  })

  // Project work: one Claude Code session per tab; events carry the tab they came from.
  const tabs: WorkTabs = new WorkTabs(
    settings,
    defaultCwd,
    (tab, ev) => {
      if (limits.observe(ev)) return
      send('claude:event', ev, 'work', tab.id)
      const many = tabs.all().length > 1
      const name = projectName(tab.cwd)
      rt.narrator.handle(ev, { id: tab.id, name, active: tab === tabs.active(), many })
      if (ev.t === 'result') usage.recordTurn(ev, tab.cwd, tab.session.sessionId)
      const n = settings().ui.notifications
      const who = many ? `${rt.character.config.name} · ${name}` : rt.character.config.name
      if (ev.t === 'permission-request' && n.permission) {
        notify(`${who} · Approval needed: ${ev.toolName}`, requestSummary(ev))
      } else if (ev.t === 'result' && n.done && !ev.interrupted && ev.durationMs > 10_000) {
        const secs = formatDuration(ev.durationMs)
        notify(
          `${who} · ${ev.isError ? 'Task failed' : 'Task complete'}`,
          ev.isError
            ? `${ev.subtype} · ${secs}`
            : `${secs} · ${ev.text.replace(/\s+/g, ' ').slice(0, 120)}`
        )
      }
    },
    () => send('tabs:changed', tabs.list())
  )

  ipcMain.handle('app:pick-directory', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory'],
      defaultPath: tabs.active().cwd
    })
    return res.canceled ? null : res.filePaths[0]
  })
  ipcMain.handle('app:default-cwd', () => tabs.active().cwd)
  ipcMain.handle('app:character', () => characterInfo(rt.character))

  ipcMain.handle('settings:get', () => settings())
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

  ipcMain.handle('claude:start', (_e, opts: { cwd: string; resume?: string }) => {
    // Switching the project folder only affects the active tab.
    const tab = tabs.active()
    tab.cwd = opts.cwd
    tab.started = true
    tab.session.cwd = opts.cwd
    send('tabs:changed', tabs.list())
    return tab.session.start(opts)
  })
  ipcMain.handle(
    'claude:send',
    async (_e, text: string, attachments?: Attachment[], mode?: SessionMode) => {
      if (mode !== 'chat') {
        const tab = tabs.active()
        await tabs.ensure(tab)
        return tab.session.send(text, attachments)
      }
      await ensureChat()
      return chat.send(text, attachments)
    }
  )
  ipcMain.handle('chat:ensure', () => ensureChat())
  ipcMain.handle('chat:new', async () => {
    const old = chat.sessionId
    await chat.stop()
    chatFull = false
    chatEscalate = false
    if (old) void chat.deleteSession(old, CHAT_DIR).catch(() => {})
    resetChatWorkspace()
    await chat.start({ cwd: CHAT_DIR })
  })
  ipcMain.handle('chat:folder', () => CHAT_DIR)
  // Chat follows the Claude Code model and effort settings.
  // Chat has its own model and effort; empty ones follow the Claude Code settings.
  ipcMain.handle('claude:set-model', async (_e, model: string, mode?: SessionMode) => {
    if (mode === 'chat') {
      store.update({ chat: { model } })
      if (chat.running) await chat.setModel(model || settings().claude.model)
      return
    }
    store.update({ claude: { model } })
    await tabs.activeSession.setModel(model)
    if (chat.running && !settings().chat.model) await chat.setModel(model)
  })
  ipcMain.handle('claude:set-effort', async (_e, effort: EffortLevel | '', mode?: SessionMode) => {
    if (mode === 'chat') {
      store.update({ chat: { effort } })
      if (chat.running) await chat.setEffort(effort || settings().claude.effort)
      return
    }
    store.update({ claude: { effort } })
    await tabs.activeSession.setEffort(effort)
    if (chat.running && !settings().chat.effort) await chat.setEffort(effort)
  })
  ipcMain.handle('claude:capabilities', () => tabs.activeSession.getCapabilities())
  ipcMain.handle('attachments:pick', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile', 'multiSelections'],
      defaultPath: tabs.active().cwd
    })
    return res.canceled ? [] : res.filePaths.map(readAttachment)
  })
  ipcMain.handle('attachments:read', (_e, path: string) => readAttachment(path))
  const dictation = new Dictation(settings, () => services.ensure('stt'))
  ipcMain.handle(
    'voice:transcribe',
    (_e, audio: ArrayBuffer, opts?: { raw?: boolean; beam?: number }) =>
      dictation.transcribe(audio, opts)
  )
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
  ipcMain.handle('voice:hush', () => rt.narrator.hush())
  ipcMain.handle('voice:speech-done', (_e, id: string) => rt.narrator.speechEnded(id))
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
  ipcMain.handle('voice:cue', (_e, key: 'talkOff' | 'needsClick' | 'sayAllowOrDeny') =>
    rt.narrator.cue(key)
  )

  ipcMain.handle('ext:mcp-list', () => tabs.activeSession.listMcp())
  ipcMain.handle('ext:mcp-toggle', (_e, name: string, enabled: boolean) =>
    tabs.activeSession.toggleMcp(name, enabled)
  )
  ipcMain.handle('ext:mcp-reconnect', (_e, name: string) => tabs.activeSession.reconnectMcp(name))
  ipcMain.handle('ext:mcp-add', async (_e, req: McpAddRequest) => {
    await ext.addMcp(tabs.active().cwd, req)
    await tabs.activeSession.restartInPlace()
  })
  ipcMain.handle('ext:mcp-remove', async (_e, name: string, scope?: string) => {
    await ext.removeMcp(tabs.active().cwd, name, scope)
    await tabs.activeSession.restartInPlace()
  })
  ipcMain.handle('ext:skills', () =>
    ext.listSkills(tabs.active().cwd, settings().extensions.disabledSkills)
  )
  ipcMain.handle('ext:skill-create', (_e, name: string, description: string) =>
    ext.createSkill(name, description)
  )
  ipcMain.handle('ext:plugins', () => ext.listPlugins())
  ipcMain.handle('ext:plugin-enable', (_e, id: string, enabled: boolean) =>
    tabs.activeSession.setPluginEnabled(
      id,
      enabled,
      Object.fromEntries(ext.listPlugins().map((p) => [p.id, p.enabled]))
    )
  )
  ipcMain.handle('ext:apply', () => tabs.activeSession.restartInPlace())
  ipcMain.handle('ext:memory-list', () => cfg.listMemory(tabs.active().cwd))
  ipcMain.handle('ext:memory-read', (_e, p: string) => cfg.readMemory(tabs.active().cwd, p))
  ipcMain.handle('ext:memory-write', (_e, p: string, text: string) =>
    cfg.writeMemory(tabs.active().cwd, p, text)
  )
  ipcMain.handle('ext:memory-delete', (_e, p: string) => cfg.deleteMemory(tabs.active().cwd, p))
  ipcMain.handle('ext:hooks-list', async () => ({
    hooks: await cfg.listHooks(tabs.active().cwd),
    files: cfg.settingsFiles(tabs.active().cwd)
  }))
  ipcMain.handle('ext:hooks-save', (_e, entry: Omit<HookEntry, 'id'>, replaceId?: string) =>
    cfg.saveHook(tabs.active().cwd, entry, replaceId)
  )
  ipcMain.handle('ext:hooks-delete', (_e, id: string) => cfg.deleteHook(tabs.active().cwd, id))
  ipcMain.handle('app:open-path', (_e, p: string) => shell.openPath(p).then(() => undefined))

  ipcMain.handle('git:status', () => git.status(tabs.active().cwd))
  ipcMain.handle('git:stage', (_e, paths: string[]) => git.stage(tabs.active().cwd, paths))
  ipcMain.handle('git:unstage', (_e, paths: string[]) => git.unstage(tabs.active().cwd, paths))
  ipcMain.handle('git:checkout', (_e, branch: string) => git.checkout(tabs.active().cwd, branch))
  ipcMain.handle('git:fetch', () => git.fetch(tabs.active().cwd))
  ipcMain.handle('git:pull', () => git.pull(tabs.active().cwd))
  ipcMain.handle('git:init', () => git.init(tabs.active().cwd))
  ipcMain.handle('git:message', () =>
    git.generateMessage(tabs.active().cwd, settings().narrator.model)
  )
  ipcMain.handle('git:commit', (_e, message: string, push: boolean) =>
    git.commitAndPush(tabs.active().cwd, message, push)
  )
  ipcMain.handle('claude:limits', () => limits.get())

  ipcMain.handle('usage:history', (_e, days: number) => usage.history(days))
  ipcMain.handle('claude:rewind', async (_e, req: RewindRequest) => {
    const res = await tabs.activeSession.rewind(req)
    if (!req.dryRun && req.what !== 'code') {
      // She shouldn't remember (or comment on) the exchange that was taken back.
      if (req.text) rt.memory.forgetFrom('work', req.text)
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

  ipcMain.handle('memory:get', () => rt.memory.get())
  ipcMain.handle('memory:save-facts', (_e, facts: string[]) => {
    rt.memory.saveFacts(facts)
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
  ipcMain.handle(
    'services:control',
    async (_e, name: ServiceName, action: 'start' | 'stop' | 'restart') => {
      if (action === 'stop') services.stop(name)
      else if (action === 'restart') await services.restart(name)
      else await services.start(name)
    }
  )
  ipcMain.handle('services:logs', (_e, name: ServiceName) => services.logs(name))

  // Chat mode's scratch sessions are not project work; keep them out of the list.
  ipcMain.handle('sessions:list', async () =>
    (await tabs.activeSession.listSessions()).filter((s) => !s.cwd.startsWith(CHAT_DIR))
  )
  ipcMain.handle('sessions:open', async (_e, id: string, cwd: string, newTab?: boolean) => {
    if (newTab) {
      await tabs.create(cwd || tabs.active().cwd, id)
      return
    }
    const tab = tabs.active()
    tab.started = true
    await tab.session.open(id, cwd)
  })
  ipcMain.handle('tabs:list', () => tabs.list())
  ipcMain.handle('tabs:history', (_e, id: string) => tabs.replay(id))
  ipcMain.handle('tabs:new', (_e, cwd?: string) => tabs.create(cwd || undefined))
  ipcMain.handle('tabs:close', (_e, id: string) => tabs.close(id))
  ipcMain.handle('tabs:activate', (_e, id: string) => tabs.activate(id))
  ipcMain.handle('sessions:rename', (_e, id: string, title: string, cwd: string) =>
    tabs.activeSession.renameSession(id, title, cwd)
  )
  ipcMain.handle('sessions:delete', (_e, id: string, cwd: string) =>
    tabs.activeSession.deleteSession(id, cwd)
  )
  ipcMain.handle('claude:interrupt', async (_e, mode?: SessionMode) => {
    if (mode === 'chat') return chat.interrupt()
    rt.narrator.onInterrupt(tabs.active().id)
    await tabs.activeSession.interrupt()
  })
  ipcMain.handle('claude:set-mode', (_e, mode: PermissionMode) =>
    tabs.activeSession.setPermissionMode(mode)
  )
  ipcMain.handle(
    'claude:permission',
    (_e, reqId: string, decision: PermissionDecision, extra?: PermissionExtra) => {
      rt.narrator.touch()
      ;(chat.hasPending(reqId)
        ? chat
        : (tabs.findPending(reqId) ?? tabs.activeSession)
      ).respondPermission(reqId, decision, extra)
    }
  )

  app.on('before-quit', () => {
    services.dispose()
    limits.dispose()
    dictation.dispose()
    rt.dispose()
    void tabs.stopAll()
    void chat.stop()
  })

  createWindow()
  // Ctrl+W closes the active tab, not the window (the default menu binds it to Close).
  mainWindow?.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.shift) return
    if (input.key.toLowerCase() !== 'w') return
    event.preventDefault()
    send('app:close-tab')
  })
  tray = new Tray(icon)
  tray.setToolTip('AI Avatar')
  tray.on('click', showMain)
  updateTray()
  const servicesReady = services.init()
  // Greet like the game's main menu once the page is up and the voice server had its chance.
  mainWindow!.webContents.once('did-finish-load', () => {
    void servicesReady
      .then(() => new Promise((r) => setTimeout(r, 1500)))
      .then(async () => rt.narrator.welcome(await usage.lastTurnAt()))
  })
  // Start the CLI right away so models and slash commands are known before the first prompt.
  void tabs.init()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
