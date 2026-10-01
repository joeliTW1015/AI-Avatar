import type { AppSession, SessionMode } from '../../../shared/types'

/** One-letter mode marks on tabs and lists */
export const MODE_MARK: Record<SessionMode, string> = { work: 'W', chat: 'C', study: 'S' }
export const MODE_NAME: Record<SessionMode, string> = { work: 'Work', chat: 'Chat', study: 'Study' }

/** "5 min ago", "3 d ago" */
export function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`
  return new Date(ms).toLocaleDateString()
}

/** Where a session lives: its document, or its folder */
export const whereOf = (s: Pick<AppSession, 'doc' | 'cwd'>): string => s.doc ?? s.cwd

export const fileName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p
