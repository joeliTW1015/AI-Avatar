import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { AppApi, AppSettings, AvatarEvent, ClaudeEvent } from '../shared/types'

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
  send: (text, attachments) => ipcRenderer.invoke('claude:send', text, attachments),
  interrupt: () => ipcRenderer.invoke('claude:interrupt'),
  setPermissionMode: (mode) => ipcRenderer.invoke('claude:set-mode', mode),
  respondPermission: (reqId, decision) => ipcRenderer.invoke('claude:permission', reqId, decision),
  onClaudeEvent: (cb) => subscribe<ClaudeEvent>('claude:event', cb),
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

  setModel: (model) => ipcRenderer.invoke('claude:set-model', model),
  setEffort: (effort) => ipcRenderer.invoke('claude:set-effort', effort),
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
  getLimits: () => ipcRenderer.invoke('claude:limits')
}

contextBridge.exposeInMainWorld('api', api)
