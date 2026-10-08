import { useEffect, useRef, useState } from 'react'
import type { ReaderHandle } from './reader'

const MIN_ZOOM = 0.1
const MAX_ZOOM = 8

/** A picture: fitted to the width at first, zoom with the toolbar or Ctrl+wheel, drag to pan. */
export function ImageReader({
  url,
  name,
  onReady,
  onPos
}: {
  url: string
  name: string
  onReady: (h: ReaderHandle) => void
  onPos: (page: number, pages: number) => void
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  /** null: fit to the view; else the scale of the natural size */
  const [zoom, setZoom] = useState<number | null>(null)
  const [error, setError] = useState(false)
  const [natural, setNatural] = useState(0)
  const cb = useRef({ onReady, onPos })
  useEffect(() => {
    cb.current = { onReady, onPos }
  })

  useEffect(() => {
    // The scale the picture is shown at now (fitted or chosen)
    const scale = (): number => {
      const el = img.current
      return el && el.naturalWidth ? el.clientWidth / el.naturalWidth : 1
    }
    const by = (steps: number): void =>
      setZoom(() => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, scale() * 1.25 ** steps)))
    const handle: ReaderHandle = {
      page: () => 1,
      pages: () => 1,
      goTo: () => {},
      zoom: (steps) => (steps === 0 ? setZoom(null) : by(steps)),
      find: () => {},
      readFrom: async () => [],
      showReading: () => {},
      showHighlight: () => {},
      outline: async () => [],
      scrollFraction: () => 0,
      scrollTo: () => {}
    }
    cb.current.onReady(handle)
    cb.current.onPos(1, 1)
    const el = box.current!
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      by(e.deltaY < 0 ? 1 : -1)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Drag to pan when the picture is larger than the view.
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    const el = e.currentTarget
    let x = e.clientX
    let y = e.clientY
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent): void => {
      el.scrollBy(x - ev.clientX, y - ev.clientY)
      x = ev.clientX
      y = ev.clientY
    }
    const end = (): void => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
  }

  return (
    <div className="img-box" ref={box} onPointerDown={onPointerDown}>
      {error ? (
        <div className="reader-error">Could not show this picture.</div>
      ) : (
        <img
          ref={img}
          src={url}
          alt={name}
          draggable={false}
          onError={() => setError(true)}
          onLoad={(e) => setNatural(e.currentTarget.naturalWidth)}
          style={
            zoom === null || !natural
              ? { maxWidth: '100%' }
              : { width: natural * zoom, maxWidth: 'none' }
          }
        />
      )}
    </div>
  )
}
