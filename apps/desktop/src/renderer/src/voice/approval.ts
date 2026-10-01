import type { PermissionDecision, PermissionMode } from '../../../shared/types'
import type { PermissionReq } from '../store/store'

export type VoiceAnswer =
  { kind: 'tool'; decision: PermissionDecision } | { kind: 'plan'; approve: PermissionMode | null }

const has = (text: string, words: RegExp): boolean => words.test(text)

// Word lists (English and Chinese); the first match in priority order wins.
const SESSION = /\b(always|for this session|every time)\b|都可以|以後都|這個\s*session/i
const EXPLAIN = /\b(explain|why|what for|what does)\b|為什麼|解釋|說明/
const DENY = /\b(deny|no|nope|don't|do not|stop|cancel|reject)\b|不要|不行|不好|不用|拒絕|取消|別/
const ALLOW =
  /\b(allow|yes|yeah|yep|ok(ay)?|go ahead|sure|do it|fine|approve)\b|可以|好|允許|同意|沒問題/
const KEEP_PLANNING = /\b(keep planning|not yet|revise|change it)\b|再想想|再改|還不要/
const APPROVE_AUTO = /\b(approve|yes)\b.*\bauto\b|\bauto( mode)?\b|自動/
const APPROVE_ASK = /\b(approve|yes)\b.*\b(ask|confirm)\b|批准.*(問|確認)/
const APPROVE = /\b(approve|yes|go ahead|ok(ay)?|sure)\b|批准|可以|好/

/** Read a spoken answer to a permission request; null when it isn't clearly one. */
export function matchApproval(text: string, plan: boolean): VoiceAnswer | null {
  const t = text.trim().toLowerCase()
  if (!t) return null
  if (plan) {
    if (has(t, KEEP_PLANNING) || has(t, DENY)) return { kind: 'plan', approve: null }
    if (has(t, APPROVE_AUTO)) return { kind: 'plan', approve: 'auto' }
    if (has(t, APPROVE_ASK)) return { kind: 'plan', approve: 'default' }
    if (has(t, APPROVE)) return { kind: 'plan', approve: 'acceptEdits' }
    return null
  }
  if (has(t, EXPLAIN)) return { kind: 'tool', decision: 'explain' }
  if (has(t, DENY)) return { kind: 'tool', decision: 'deny' }
  if (has(t, SESSION)) return { kind: 'tool', decision: 'allow-session' }
  if (has(t, ALLOW)) return { kind: 'tool', decision: 'allow' }
  return null
}

const RISKY_COMMAND =
  /(^|[\s;&|(])(rm|rmdir|sudo|mkfs|dd|shred|truncate)\s|git\s+(push|reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D|checkout\s+--\s)|chmod\s+-R|chown\s+-R|curl[^|]*\|\s*(ba)?sh|wget[^|]*\|\s*(ba)?sh|>\s*\/dev\/|:\(\)\s*\{/
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/**
 * Requests that only a click may approve: destructive shell commands, file changes outside the
 * project, and tools whose name says they delete things.
 */
export function isRisky(req: PermissionReq, cwd: string): boolean {
  const i = req.input
  if (req.toolName === 'Bash' && typeof i.command === 'string') return RISKY_COMMAND.test(i.command)
  if (FILE_TOOLS.has(req.toolName)) {
    const p = String(i.file_path ?? i.notebook_path ?? '')
    if (!p) return false
    const root = cwd.replace(/\/$/, '') + '/'
    return p.startsWith('/') && !p.startsWith(root)
  }
  return /delete|remove|drop|destroy/i.test(req.toolName)
}
