import type { ClaudeSession } from '../claude/session'

/** What runs a page: Claude Code (Agent SDK), a chat API (Gemini, local) or another coding agent over ACP */
export type BackendKind = 'claude' | 'api' | 'acp'

/**
 * The part of a page's session the rest of the app uses. `ClaudeSession` is the reference
 * implementation; other backends implement the same surface and emit the same `ClaudeEvent`s,
 * answering Claude-only calls (rewind, MCP management, Remote Control, Ultracode, plan limits)
 * with "not available" — check `kind` before offering those.
 */
export type Backend = Pick<
  ClaudeSession,
  | 'on'
  | 'start'
  | 'open'
  | 'stop'
  | 'dispose'
  | 'send'
  | 'interrupt'
  | 'setModel'
  | 'setEffort'
  | 'setPermissionMode'
  | 'respondPermission'
  | 'hasPending'
  | 'restartInPlace'
  | 'rewind'
  | 'getCapabilities'
  | 'listMcp'
  | 'toggleMcp'
  | 'reconnectMcp'
  | 'reloadPlugins'
  | 'setRemote'
  | 'wantRemote'
  | 'setUltracode'
  | 'wantUltracode'
  | 'fetchLimits'
  | 'running'
  | 'working'
  | 'outdated'
  | 'sessionId'
  | 'cwd'
> & { readonly kind: BackendKind }

/** Thrown by backends for features only Claude Code has */
export const claudeOnly = (what: string): Error =>
  new Error(`${what} is only available on Claude pages`)
