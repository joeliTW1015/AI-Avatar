import { useEffect, useState } from 'react'
import { onPadFrame, type PadFrame } from './controller'

/** The pad's current state, throttled for drawing (null: no controller) */
export function usePadFrame(): PadFrame | null {
  const [frame, setFrame] = useState<PadFrame | null>(null)
  useEffect(() => {
    let last = 0
    return onPadFrame((f) => {
      const now = performance.now()
      if (now - last < 50) return
      last = now
      setFrame(f)
    })
  }, [])
  return frame
}
