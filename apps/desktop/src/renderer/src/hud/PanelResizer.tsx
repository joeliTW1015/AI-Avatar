import { useEffect, useRef } from 'react'

/** The log panel never gets narrower than this (the input row needs it)… */
const PANEL_MIN = 460
/**
 * …and the stage keeps at least this much, or more when its own HUD needs it (the bottom strip
 * of status + meters; the nav row beside the objective column at its narrowest): nothing on it
 * is squeezed.
 */
const STAGE_MIN = 620
/** Study pages: the narrowest the reader may get (two files side by side need more) */
const READER_MIN = 480
const READER_SPLIT_MIN = 760
/** .stage-strip's left + right inset; what the nav row leaves for the objective column (main.css) */
const STRIP_INSET = 64
const NAV_RESERVE = 290
const KEY_STEP = 24
const STORE_KEY = 'panelWidth'

/** Natural width of a row's items (overflowing ones included) plus the gaps between them. */
function rowWidth(row: Element | null): number {
  if (!row) return 0
  const items = [...row.children] as HTMLElement[]
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0
  return (
    items.reduce((sum, el) => sum + Math.max(el.offsetWidth, el.scrollWidth), 0) +
    gap * Math.max(0, items.length - 1)
  )
}

/** The narrowest stage whose HUD still fits unsqueezed. */
function stageMin(): number {
  // Study pages: the reader replaces the stage HUD; it just needs room for the nav and the page.
  if (document.querySelector('.app[data-mode="study"]:not([data-study-view="chat"])'))
    return Math.ceil(
      Math.max(
        document.querySelector('.study-reader[data-split="1"]') ? READER_SPLIT_MIN : READER_MIN,
        rowWidth(document.querySelector('.navbar')) + 48
      )
    )
  const strip = rowWidth(document.querySelector('.stage-strip')) + STRIP_INSET
  const nav = rowWidth(document.querySelector('.navbar')) + NAV_RESERVE
  return Math.ceil(Math.max(STAGE_MIN, strip, nav))
}

/** Panel width limits for the current window. */
function clamp(w: number): number {
  const max = window.innerWidth - stageMin()
  return Math.round(Math.max(PANEL_MIN, Math.min(w, max)))
}

function load(): number | null {
  try {
    const v = Number(localStorage.getItem(STORE_KEY))
    return v > 0 ? v : null
  } catch {
    return null
  }
}

function save(w: number | null): void {
  try {
    if (w === null) localStorage.removeItem(STORE_KEY)
    else localStorage.setItem(STORE_KEY, String(w))
  } catch {
    // Not remembered; the width still applies for this run.
  }
}

/** Apply a width to the layout (null: back to the default, which follows the window). */
function apply(w: number | null): void {
  const root = document.querySelector<HTMLElement>('.app')
  if (!root) return
  if (w === null) root.style.removeProperty('--panel-w')
  else root.style.setProperty('--panel-w', `${w}px`)
}

/**
 * Drag handle on the log panel's left edge: sets the split between the stage and the log within
 * limits that keep both usable. Double-click resets it; arrow keys nudge it. The chosen width is
 * remembered (it is the user's wanted width; each window size clamps it again).
 */
export function PanelResizer(): React.JSX.Element {
  const wanted = useRef<number | null>(load())
  const handle = useRef<HTMLDivElement>(null)

  const set = (w: number | null, remember = true): void => {
    const v = w === null ? null : clamp(w)
    apply(v)
    if (remember) {
      wanted.current = w === null ? null : v
      save(wanted.current)
    }
    handle.current?.setAttribute('aria-valuenow', String(currentWidth()))
  }

  useEffect(() => {
    if (wanted.current !== null) set(wanted.current, false)
    // A smaller window clamps the wanted width; a larger one gives it back.
    const onResize = (): void => {
      if (wanted.current !== null) set(wanted.current, false)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    document.body.dataset.resizing = '1'
    let last = window.innerWidth - e.clientX
    const move = (ev: PointerEvent): void => {
      last = window.innerWidth - ev.clientX
      set(last, false)
    }
    // Released (or the pointer lost, e.g. let go outside the window): keep the last width.
    const end = (): void => {
      set(last)
      delete document.body.dataset.resizing
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
      el.removeEventListener('pointercancel', end)
      el.removeEventListener('lostpointercapture', end)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
    el.addEventListener('lostpointercapture', end)
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    set(currentWidth() + (e.key === 'ArrowLeft' ? KEY_STEP : -KEY_STEP))
  }

  return (
    <div
      ref={handle}
      className="panel-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the log panel"
      aria-valuemin={PANEL_MIN}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onDoubleClick={() => set(null)}
      onKeyDown={onKeyDown}
    />
  )
}

function currentWidth(): number {
  return document.querySelector<HTMLElement>('.panel')?.offsetWidth ?? PANEL_MIN
}
