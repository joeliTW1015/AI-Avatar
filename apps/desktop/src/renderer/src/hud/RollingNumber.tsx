import { useEffect, useRef, useState } from 'react'

/** A number that rolls to its new value (ease-out, ~600 ms); instant with reduced motion. */
export function RollingNumber({
  value,
  format = (v) => String(Math.round(v)),
  ms = 600
}: {
  value: number
  format?: (v: number) => string
  ms?: number
}): React.JSX.Element {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    if (still) return
    const start = performance.now()
    const a = from.current
    let raf = 0
    const tick = (now: number): void => {
      const t = Math.min(1, (now - start) / ms)
      const v = a + (value - a) * (1 - (1 - t) ** 3)
      setShown(v)
      from.current = v
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, ms, still])
  return <span className="rolling-number">{format(still ? value : shown)}</span>
}
