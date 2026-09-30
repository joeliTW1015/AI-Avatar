import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type {
  AppApi,
  AppSettings,
  AvatarEvent,
  ClaudeEvent,
  MemoryState,
  ServiceState,
  SessionMode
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
  startSession: (opts) => ipcRenderer.invoke('claude:start', opts),
  send: (text, attachments, mode) => ipcRenderer.invoke('claude:send', text, attachments, mode),
  interrupt: (mode) => ipcRenderer.invoke('claude:interrupt', mode),
  chatEnsure: () => ipcRenderer.invoke('chat:ensure'),
  chatNew: () => ipcRenderer.invoke('chat:new'),
  chatFolder: () => ipcRenderer.invoke('chat:folder'),
  setPermissionMode: (mode) => ipcRenderer.invoke('claude:set-mode', mode),
  respondPermission: (reqId, decision, extra) =>
    ipcRenderer.invoke('claude:permission', reqId, decision, extra),
  onClaudeEvent: (cb) => {
    const listener = (_e: IpcRendererEvent, ev: ClaudeEvent, src?: SessionMode): void =>
      cb(ev, src ?? 'work')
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

  setModel: (model, mode) => ipcRenderer.invoke('claude:set-model', model, mode),
  setEffort: (effort, mode) => ipcRenderer.invoke('claude:set-effort', effort, mode),
  getCapabilities: () => ipcRenderer.invoke('claude:capabilities'),
  pickAttachments: () => ipcRenderer.invoke('attachments:pick'),
  readAttachment: (path) => ipcRenderer.invoke('attachments:read', path),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  listSessions: () => ipcRenderer.invoke('sessions:list'),
  openSession: (id, cwd) => ipcRenderer.invoke('sessions:open', id, cwd),
  renameSession: (id, title, cwd) => ipcRenderer.invoke('sessions:rename', id, title, cwd),
  deleteSession: (id, cwd) => ipcRenderer.invoke('sessions:delete', id, cwd),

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

  transcribe: (audio) => ipcRenderer.invoke('voice:transcribe', audio),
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

  memoryGet: () => ipcRenderer.invoke('memory:get'),
  memorySaveFacts: (facts) => ipcRenderer.invoke('memory:save-facts', facts),
  memoryConsolidate: () => ipcRenderer.invoke('memory:consolidate'),
  memoryClear: (what) => ipcRenderer.invoke('memory:clear', what),
  onMemoryChanged: (cb) => subscribe<MemoryState>('memory:changed', cb)
}

contextBridge.exposeInMainWorld('api', api)
