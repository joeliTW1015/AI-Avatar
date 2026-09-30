import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  dialog,
  protocol,
  net,
  session as electronSession
} from 'electron'
import { join, normalize, relative, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import type {
  AppSettings,
  Attachment,
  AvatarEvent,
  CharacterConfig,
  ClaudeEvent,
  EffortLevel,
  McpAddRequest,
  PermissionDecision,
  PermissionMode,
  SettingsPatch,
  SpokenLine
} from '../shared/types'
import { readAttachment } from './claude/attachments'
import * as ext from './extensions'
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
let mainWindow: BrowserWindow | null = null

function send(channel: string, payload?: ClaudeEvent | AvatarEvent | AppSettings): void {
  mainWindow?.webContents.send(channel, payload)
}

/** Everything tied to the active character; rebuilt when the character or its files change. */
class Runtime {
  readonly character: Character
  readonly tts: GptSovitsTts
  readonly narrator: Narrator

  constructor(id: string, settings: () => AppSettings) {
    this.character = loadCharacter(id)
    this.tts = new GptSovitsTts(this.character, settings, (ok, detail) =>
      send('avatar:event', { t: 'tts-status', ok, detail })
    )
    this.narrator = new Narrator(this.character, this.tts, settings, (ev) =>
      send('avatar:event', ev)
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
      preload: join(here, '../preload/index.mjs'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => (mainWindow = null))

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(here, '../renderer/index.html'))
  }
}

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
  const session = new ClaudeSession(settings)
  session.cwd = settings().claude.defaultCwd || process.env.AVATAR_CWD || homedir()

  let rt = new Runtime(settings().character, settings)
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
    }
    send('settings:changed', next)
  })

  session.on((ev) => {
    send('claude:event', ev)
    rt.narrator.handle(ev)
  })

  ipcMain.handle('app:pick-directory', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory'],
      defaultPath: session.cwd
    })
    return res.canceled ? null : res.filePaths[0]
  })
  ipcMain.handle('app:default-cwd', () => session.cwd)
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
    session.cwd = opts.cwd
    return session.start(opts)
  })
  ipcMain.handle('claude:send', (_e, text: string, attachments?: Attachment[]) =>
    session.send(text, attachments)
  )
  ipcMain.handle('claude:set-model', async (_e, model: string) => {
    store.update({ claude: { model } })
    await session.setModel(model)
  })
  ipcMain.handle('claude:set-effort', async (_e, effort: EffortLevel | '') => {
    store.update({ claude: { effort } })
    await session.setEffort(effort)
  })
  ipcMain.handle('claude:capabilities', () => session.getCapabilities())
  ipcMain.handle('attachments:pick', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile', 'multiSelections'],
      defaultPath: session.cwd
    })
    return res.canceled ? [] : res.filePaths.map(readAttachment)
  })
  ipcMain.handle('attachments:read', (_e, path: string) => readAttachment(path))
  const dictation = new Dictation(settings)
  ipcMain.handle('voice:transcribe', (_e, audio: ArrayBuffer) => dictation.transcribe(audio))

  ipcMain.handle('ext:mcp-list', () => session.listMcp())
  ipcMain.handle('ext:mcp-toggle', (_e, name: string, enabled: boolean) =>
    session.toggleMcp(name, enabled)
  )
  ipcMain.handle('ext:mcp-reconnect', (_e, name: string) => session.reconnectMcp(name))
  ipcMain.handle('ext:mcp-add', async (_e, req: McpAddRequest) => {
    await ext.addMcp(session.cwd, req)
    await session.restartInPlace()
  })
  ipcMain.handle('ext:mcp-remove', async (_e, name: string, scope?: string) => {
    await ext.removeMcp(session.cwd, name, scope)
    await session.restartInPlace()
  })
  ipcMain.handle('ext:skills', () =>
    ext.listSkills(session.cwd, settings().extensions.disabledSkills)
  )
  ipcMain.handle('ext:skill-create', (_e, name: string, description: string) =>
    ext.createSkill(name, description)
  )
  ipcMain.handle('ext:plugins', () => ext.listPlugins())
  ipcMain.handle('ext:plugin-enable', (_e, id: string, enabled: boolean) =>
    session.setPluginEnabled(
      id,
      enabled,
      Object.fromEntries(ext.listPlugins().map((p) => [p.id, p.enabled]))
    )
  )
  ipcMain.handle('ext:apply', () => session.restartInPlace())
  ipcMain.handle('app:open-path', (_e, p: string) => shell.openPath(p).then(() => undefined))

  ipcMain.handle('git:status', () => git.status(session.cwd))
  ipcMain.handle('git:stage', (_e, paths: string[]) => git.stage(session.cwd, paths))
  ipcMain.handle('git:unstage', (_e, paths: string[]) => git.unstage(session.cwd, paths))
  ipcMain.handle('git:checkout', (_e, branch: string) => git.checkout(session.cwd, branch))
  ipcMain.handle('git:fetch', () => git.fetch(session.cwd))
  ipcMain.handle('git:pull', () => git.pull(session.cwd))
  ipcMain.handle('git:init', () => git.init(session.cwd))
  ipcMain.handle('git:message', () => git.generateMessage(session.cwd, settings().narrator.model))
  ipcMain.handle('git:commit', (_e, message: string, push: boolean) =>
    git.commitAndPush(session.cwd, message, push)
  )
  ipcMain.handle('claude:limits', () => session.getLimits())

  ipcMain.handle('sessions:list', () => session.listSessions())
  ipcMain.handle('sessions:open', (_e, id: string, cwd: string) => session.open(id, cwd))
  ipcMain.handle('sessions:rename', (_e, id: string, title: string, cwd: string) =>
    session.renameSession(id, title, cwd)
  )
  ipcMain.handle('sessions:delete', (_e, id: string, cwd: string) => session.deleteSession(id, cwd))
  ipcMain.handle('claude:interrupt', async () => {
    rt.narrator.onInterrupt()
    await session.interrupt()
  })
  ipcMain.handle('claude:set-mode', (_e, mode: PermissionMode) => session.setPermissionMode(mode))
  ipcMain.handle('claude:permission', (_e, reqId: string, decision: PermissionDecision) =>
    session.respondPermission(reqId, decision)
  )

  app.on('before-quit', () => {
    dictation.dispose()
    rt.dispose()
    void session.stop()
  })

  createWindow()
  // Start the CLI right away so models and slash commands are known before the first prompt.
  void session.start({ cwd: session.cwd })

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
