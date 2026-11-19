import { useEffect, useState } from 'react'

/** "12:34" countdown (h:mm:ss past an hour) */
export function left(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** Seconds tick for countdowns */
export function useNow(on = true): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** When a message was sent: "14:05" today, "11/18 14:05" this year, else "2025/11/18 14:05" */
export function stampText(at: number, now = Date.now()): string {
  const d = new Date(at)
  const n = new Date(now)
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (d.toDateString() === n.toDateString()) return time
  const day = `${d.getMonth() + 1}/${d.getDate()}`
  return d.getFullYear() === n.getFullYear()
    ? `${day} ${time}`
    : `${d.getFullYear()}/${day} ${time}`
}
