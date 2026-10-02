const ORD = (n: number): string =>
  n % 10 === 1 && n !== 11
    ? 'ST'
    : n % 10 === 2 && n !== 12
      ? 'ND'
      : n % 10 === 3 && n !== 13
        ? 'RD'
        : 'TH'

/** "OCTOBER 2ND, 2026 · AM 11:24:08", the way the game dates its chapters */
export function dbhDate(ts: number): string {
  const d = new Date(ts)
  const month = d.toLocaleString('en-US', { month: 'long' }).toUpperCase()
  const h = d.getHours()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${month} ${d.getDate()}${ORD(d.getDate())}, ${d.getFullYear()} · ${h < 12 ? 'AM' : 'PM'} ${pad(h % 12 || 12)}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
