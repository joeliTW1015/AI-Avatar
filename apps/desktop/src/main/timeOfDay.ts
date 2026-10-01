const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Part of the day, in words (a bare "11:05" let the model take late morning for late night). */
export function partOfDay(h: number): string {
  if (h < 5) return 'in the small hours'
  if (h < 8) return 'early morning'
  if (h < 11) return 'morning'
  if (h < 12) return 'late morning'
  if (h < 17) return 'afternoon'
  if (h < 21) return 'evening'
  return 'night'
}

/** "11:05 AM, late morning, Thursday" — 12-hour clock, AM/PM and the part of the day spelled out. */
export function clock(d = new Date()): string {
  const h = d.getHours()
  const h12 = h % 12 || 12
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${h12}:${mm} ${h < 12 ? 'AM' : 'PM'}, ${partOfDay(h)}, ${WEEKDAYS[d.getDay()]}`
}

/** A date and clock time for memory entries: "2026-10-01, 11:05 AM, late morning, Thursday" */
export function stamp(ts: number): string {
  const d = new Date(ts)
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return `${date}, ${clock(d)}`
}
