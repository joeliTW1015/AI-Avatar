/** A duration as H:MM:SS (0:00:42, 1:03:07). */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** A duration in words, for spoken lines: "42 s", "12 min 4 s", "1 h 3 min". */
export function spokenDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h) return `${h} h${m ? ` ${m} min` : ''}`
  if (m) return `${m} min${s ? ` ${s} s` : ''}`
  return `${s} s`
}
