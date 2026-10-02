import { useEffect, useState } from 'react'

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&*+=/<>'
const reduced = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * DBH-style text decode: scrambled glyphs settle into the text left to right over `ms`.
 * Changing `text` (or `key`) plays it again; with reduced motion the text shows at once.
 */
export function useDecode(text: string, ms = 450, delay = 0): string {
  const still = reduced()
  const [shown, setShown] = useState('')
  useEffect(() => {
    if (still) return
    let raf = 0
    const start = performance.now() + delay
    const tick = (now: number): void => {
      const t = Math.max(0, Math.min(1, (now - start) / ms))
      const settled = Math.floor(t * text.length)
      let out = text.slice(0, settled)
      for (let i = settled; i < text.length; i++)
        out += text[i] === ' ' ? ' ' : GLYPHS[Math.floor(Math.random() * GLYPHS.length)]
      setShown(t <= 0 ? '' : out)
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [text, ms, delay, still])
  return still ? text : shown
}
