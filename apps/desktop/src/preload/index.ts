import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type {
  AppApi,
  AppSettings,
  AvatarEvent,
  ClaudeEvent,
  MemoryState,
  ServiceState,
  TabsState,
  Timer,
  MusicState
} from '../shared/types'

function subscribe<T>(channel: string, cb: (ev: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, ev: T): void => cb(ev)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: AppApi = {
  pickDirectory: () => ipcRenderer.invoke('app:pick-directory'),
  getDefaultCwd: () => ipcRenderer.invoke('app:default-cwd'),
  getCharacter: () => ipcRenderer.invoke('app:character'),
  send: (text, attachments, page) => ipcRenderer.invoke('claude:send', text, attachments, page),
  interrupt: (page) => ipcRenderer.invoke('claude:interrupt', page),
  setPermissionMode: (mode) => ipcRenderer.invoke('claude:set-mode', mode),
  respondPermission: (reqId, decision, extra) =>
    ipcRenderer.invoke('claude:permission', reqId, decision, extra),
  onClaudeEvent: (cb) => {
    const listener = (_e: IpcRendererEvent, ev: ClaudeEvent, page?: string): void => cb(ev, page)
    ipcRenderer.on('claude:event', listener)
    return () => ipcRenderer.removeListener('claude:event', listener)
  },
  onAvatarEvent: (cb) => subscribe<AvatarEvent>('avatar:event', cb),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  defaultPromptTemplate: () => ipcRenderer.invoke('settings:default-prompt'),
  onSettingsChanged: (cb) => subscribe<AppSettings>('settings:changed', cb),
  listCharacters: () => ipcRenderer.invoke('characters:list'),
  getCharacterBundle: (id) => ipcRenderer.invoke('characters:get', id),
  saveCharacter: (id, data) => ipcRenderer.invoke('characters:save', id, data),
  listVoiceCandidates: (id) => ipcRenderer.invoke('characters:candidates', id),
  useVoiceCandidate: (id, file) => ipcRenderer.invoke('characters:use-candidate', id, file),
  previewVoice: (line) => ipcRenderer.invoke('voice:preview', line),
  onCharacterChanged: (cb) => subscribe<void>('app:character-changed', cb),

  setModel: (model, page) => ipcRenderer.invoke('claude:set-model', model, page),
  setEffort: (effort, page) => ipcRenderer.invoke('claude:set-effort', effort, page),
  getCapabilities: () => ipcRenderer.invoke('claude:capabilities'),
  pickAttachments: () => ipcRenderer.invoke('attachments:pick'),
  readAttachment: (path) => ipcRenderer.invoke('attachments:read', path),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  listImportable: () => ipcRenderer.invoke('sessions:importable'),
  appSessions: () => ipcRenderer.invoke('sessions:list'),
  createSession: (req) => ipcRenderer.invoke('sessions:create', req),
  openAppSession: (id) => ipcRenderer.invoke('sessions:open', id),
  renameAppSession: (id, name) => ipcRenderer.invoke('sessions:rename', id, name),
  deleteAppSession: (id) => ipcRenderer.invoke('sessions:delete', id),
  pickDocument: () => ipcRenderer.invoke('app:pick-document'),
  timersList: () => ipcRenderer.invoke('timers:list'),
  timersAdd: (req) => ipcRenderer.invoke('timers:add', req),
  timersCancel: (id) => ipcRenderer.invoke('timers:cancel', id),
  timersSnooze: (id, minutes) => ipcRenderer.invoke('timers:snooze', id, minutes),
  onTimers: (cb) => subscribe<Timer[]>('timers:changed', cb),
  musicLibrary: () => ipcRenderer.invoke('music:library'),
  musicSearch: (q) => ipcRenderer.invoke('music:search', q),
  musicPlay: (req) => ipcRenderer.invoke('music:play', req),
  musicControl: (action) => ipcRenderer.invoke('music:control', action),
  musicSetMode: (mode) => ipcRenderer.invoke('music:set-mode', mode),
  musicState: () => ipcRenderer.invoke('music:state'),
  musicEnded: (failed) => ipcRenderer.invoke('music:ended', failed),
  musicPickFolder: () => ipcRenderer.invoke('music:pick-folder'),
  musicOpenFolder: () => ipcRenderer.invoke('music:open-folder'),
  onMusic: (cb) => subscribe<MusicState>('music:state', cb),
  onMusicDuck: (cb) => subscribe<boolean>('music:duck', cb),
  setScene: (id) => ipcRenderer.invoke('scene:set', id),
  studyOpen: (page) => ipcRenderer.invoke('study:open', page),
  studyIndex: (page, pages) => ipcRenderer.invoke('study:index', page, pages),
  studySaveAnnotations: (doc, a) => ipcRenderer.invoke('study:annotations', doc, a),
  studyTranslate: (text) => ipcRenderer.invoke('study:translate', text),
  studyRead: (page, chunks, full) => ipcRenderer.invoke('study:read', page, chunks, full),
  studyStopReading: () => ipcRenderer.invoke('study:stop'),
  studyCapture: (rect) => ipcRenderer.invoke('study:capture', rect),
  studyExportNotes: (page, withChat) => ipcRenderer.invoke('study:export', page, withChat),
  listSessionFiles: (page) => ipcRenderer.invoke('files:list', page),
  openSessionFile: (path) => ipcRenderer.invoke('files:open', path),
  saveSessionFileAs: (path) => ipcRenderer.invoke('files:save-as', path),

  listMcp: () => ipcRenderer.invoke('ext:mcp-list'),
  toggleMcp: (name, enabled) => ipcRenderer.invoke('ext:mcp-toggle', name, enabled),
  reconnectMcp: (name) => ipcRenderer.invoke('ext:mcp-reconnect', name),
  addMcp: (req) => ipcRenderer.invoke('ext:mcp-add', req),
  removeMcp: (name, scope) => ipcRenderer.invoke('ext:mcp-remove', name, scope),
  listSkills: () => ipcRenderer.invoke('ext:skills'),
  createSkill: (name, description) => ipcRenderer.invoke('ext:skill-create', name, description),
  listPlugins: () => ipcRenderer.invoke('ext:plugins'),
  setPluginEnabled: (id, enabled) => ipcRenderer.invoke('ext:plugin-enable', id, enabled),
  applyExtensions: () => ipcRenderer.invoke('ext:apply'),
  openPath: (p) => ipcRenderer.invoke('app:open-path', p),

  gitStatus: () => ipcRenderer.invoke('git:status'),
  gitStage: (paths) => ipcRenderer.invoke('git:stage', paths),
  gitUnstage: (paths) => ipcRenderer.invoke('git:unstage', paths),
  gitCheckout: (branch) => ipcRenderer.invoke('git:checkout', branch),
  gitFetch: () => ipcRenderer.invoke('git:fetch'),
  gitPull: () => ipcRenderer.invoke('git:pull'),
  gitInit: () => ipcRenderer.invoke('git:init'),
  gitGenerateMessage: () => ipcRenderer.invoke('git:message'),
  gitCommitPush: (message, push) => ipcRenderer.invoke('git:commit', message, push),

  transcribe: (audio, opts) => ipcRenderer.invoke('voice:transcribe', audio, opts),
  setTalkActive: (on) => ipcRenderer.invoke('voice:talk', on),
  talkWanted: () => ipcRenderer.invoke('voice:talk-wanted'),
  hush: () => ipcRenderer.invoke('voice:hush'),
  speechDone: (id) => ipcRenderer.invoke('voice:speech-done', id),
  vadProbs: (pcm) => ipcRenderer.invoke('voice:vad', pcm),
  talkCue: (key) => ipcRenderer.invoke('voice:cue', key),
  getLimits: () => ipcRenderer.invoke('claude:limits'),

  servicesStatus: () => ipcRenderer.invoke('services:status'),
  serviceControl: (name, action) => ipcRenderer.invoke('services:control', name, action),
  serviceLogs: (name) => ipcRenderer.invoke('services:logs', name),
  onServices: (cb) => subscribe<ServiceState[]>('services:event', cb),

  usageHistory: (days) => ipcRenderer.invoke('usage:history', days),

  listMemory: () => ipcRenderer.invoke('ext:memory-list'),
  readMemory: (path) => ipcRenderer.invoke('ext:memory-read', path),
  writeMemory: (path, text) => ipcRenderer.invoke('ext:memory-write', path, text),
  deleteMemory: (path) => ipcRenderer.invoke('ext:memory-delete', path),
  listHooks: () => ipcRenderer.invoke('ext:hooks-list'),
  saveHook: (entry, replaceId) => ipcRenderer.invoke('ext:hooks-save', entry, replaceId),
  deleteHook: (id) => ipcRenderer.invoke('ext:hooks-delete', id),

  rewind: (req) => ipcRenderer.invoke('claude:rewind', req),
  tabsList: () => ipcRenderer.invoke('tabs:list'),
  tabsHistory: (id) => ipcRenderer.invoke('tabs:history', id),
  tabsClose: (id) => ipcRenderer.invoke('tabs:close', id),
  tabsActivate: (id) => ipcRenderer.invoke('tabs:activate', id),
  onTabsChanged: (cb) => subscribe<TabsState>('tabs:changed', cb),
  onCloseTabKey: (cb) => subscribe<void>('app:close-tab', cb),
  togglePet: (open) => ipcRenderer.invoke('pet:toggle', open),
  petOpen: () => ipcRenderer.invoke('pet:open'),
  onPetChanged: (cb) => subscribe<boolean>('pet:changed', cb),
  memoryGet: () => ipcRenderer.invoke('memory:get'),
  memorySaveFacts: (facts) => ipcRenderer.invoke('memory:save-facts', facts),
  memoryConsolidate: () => ipcRenderer.invoke('memory:consolidate'),
  memoryClear: (what) => ipcRenderer.invoke('memory:clear', what),
  onMemoryChanged: (cb) => subscribe<MemoryState>('memory:changed', cb)
}

contextBridge.exposeInMainWorld('api', api)
