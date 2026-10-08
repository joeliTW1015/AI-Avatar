/** The query's characters appear in order in the text ("w1sl" → "week1/slides.pdf") */
function subsequence(q: string, text: string): boolean {
  let i = 0
  for (const c of text) if (c === q[i]) i++
  return i === q.length
}

/**
 * How well a quick-open query fits a file path, 0…1 (0: not at all): the file name counts most
 * (whole, start, inside), then the path, then every word somewhere in the path, then letters in
 * order. Shorter paths win ties.
 */
export function fileScore(query: string, rel: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const path = rel.toLowerCase()
  const name = path.slice(path.lastIndexOf('/') + 1)
  const stem = name.replace(/\.[^.]+$/, '')
  const short = 0.05 / (1 + path.length / 40)
  if (name === q || stem === q) return 1
  if (name.startsWith(q)) return 0.9 + short
  if (name.includes(q)) return 0.8 + short
  if (path.includes(q)) return 0.7 + short
  const words = q.split(/\s+/).filter(Boolean)
  if (words.length > 1 && words.every((w) => path.includes(w))) return 0.65 + short
  const flat = q.replace(/\s+/g, '')
  if (subsequence(flat, name)) return 0.55 + short
  if (subsequence(flat, path)) return 0.4 + short
  return 0
}
