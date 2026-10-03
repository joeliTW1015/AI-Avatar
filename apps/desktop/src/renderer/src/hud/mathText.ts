/** A `$` that opens an amount: "$5", "$1,200.50", "$3K" */
const AMOUNT = /(^|[^\\$])\$(?=\d[\d,]*(?:\.\d+)?(?:[KkMmBb])?(?:[\s,.;:!?)/]|$))/gm

/**
 * `$3 \neq 4$` or `$0 < x < 1$` also start with a digit: it is math, not a price, when a closing
 * `$` follows on the same line (not after a space, not before a digit) around something formula-like.
 */
function opensMath(line: string, at: number): boolean {
  for (let j = at + 2; j < line.length; j++) {
    if (line[j] === '\\') j++
    else if (line[j] === '$') {
      const inner = line.slice(at + 1, j)
      return !/\s/.test(line[j - 1]) && !/\d/.test(line[j + 1] ?? '') && /[\\^_<>=≠≤≥]/.test(inner)
    }
  }
  return false
}

/**
 * Math the way Claude writes it, without eating prices: \( \) and \[ \] become $ / $$, and a
 * dollar sign before an amount ("$5", "$1,200.50") stays a dollar sign. Code is left alone.
 */
export function prepareMath(md: string): string {
  return md
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
            .replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m.trim()}$`)
            .split('\n')
            .map((line) =>
              line.replace(AMOUNT, (m, pre: string, off: number, all: string) =>
                opensMath(all, off + pre.length) ? m : `${pre}\\$`
              )
            )
            .join('\n')
    )
    .join('')
}
