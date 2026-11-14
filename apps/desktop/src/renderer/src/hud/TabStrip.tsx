import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { logOf, switchTab, useStore } from '../store/store'
import { MODE_MARK, MODE_NAME } from './sessionText'
import { closeTab } from './tabs'

type TabState = 'idle' | 'working' | 'alert' | 'unread'

/** How far (px) the pointer must move before a press on a tab becomes a drag */
const DRAG_START = 5
/** Near this many px from the list's edge a drag scrolls an overflowing list */
const EDGE = 28

/** A tab being dragged: where it was, how far it moved, where it would land */
interface Drag {
  from: number
  dx: number
  to: number
  /** Room the dragged tab takes (its width + the gap), for the others moving aside */
  stride: number
}

/** Where a tab dragged `dx` px would land, from the tabs' positions when the drag began */
function landing(rects: { left: number; width: number }[], from: number, dx: number): number {
  const centre = rects[from].left + rects[from].width / 2 + dx
  let to = from
  rects.forEach((r, j) => {
    const c = r.left + r.width / 2
    if (j > from && c < centre) to = j
    if (j < from && c > centre) to = Math.min(to, j)
  })
  return to
}

const STATE_TEXT: Record<TabState, string> = {
  idle: '',
  working: 'Working',
  alert: 'Needs approval',
  unread: 'Finished'
}

/**
 * Pages above the log: one session each (work, chat or study), all running at once. The mode
 * mark says what kind; a dot shows what each is doing — amber working, red waiting for approval,
 * blue finished while you were away. Drag a tab sideways to change the order.
 */
export function TabStrip(): React.JSX.Element | null {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTab)
  // One string for every tab's state keeps the selector stable.
  const states = useStore((s) =>
    s.tabs
      .map((t) => {
        if (s.permissions.some((p) => p.tab === t.id)) return 'alert'
        const log = logOf(s, t.id)
        return log.busy ? 'working' : log.unread ? 'unread' : 'idle'
      })
      .join(',')
  ).split(',') as TabState[]

  // Too many pages for the width: the list scrolls, and the active one stays in view.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current
      ?.querySelector('[data-active="1"]')
      ?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [active, tabs.length])

  // Drag a tab sideways to move it; the others step aside, the order is kept in main.
  const [drag, setDrag] = useState<Drag | null>(null)
  const press = useRef<{
    id: string
    from: number
    x: number
    scroll: number
    rects: { left: number; width: number }[]
    stride: number
    on: boolean
    to: number
  } | null>(null)
  const swallowClick = useRef(false)

  const onPress = (e: ReactPointerEvent<HTMLButtonElement>, id: string, i: number): void => {
    if (e.button !== 0 || !list.current) return
    const items = [...list.current.querySelectorAll<HTMLElement>(':scope > .tab-item')]
    const rects = items.map((el) => ({ left: el.offsetLeft, width: el.offsetWidth }))
    const gap = rects.length > 1 ? rects[1].left - rects[0].left - rects[0].width : 0
    press.current = {
      id,
      from: i,
      x: e.clientX,
      scroll: list.current.scrollLeft,
      rects,
      stride: rects[i].width + Math.max(0, gap),
      on: false,
      to: i
    }
  }
  const onMove = (e: ReactPointerEvent<HTMLButtonElement>): void => {
    const p = press.current
    const el = list.current
    if (!p || !el) return
    if (!p.on) {
      if (Math.abs(e.clientX - p.x) < DRAG_START) return
      p.on = true
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    // Near an edge of an overflowing list: scroll it along.
    const box = el.getBoundingClientRect()
    if (e.clientX < box.left + EDGE) el.scrollLeft -= 8
    else if (e.clientX > box.right - EDGE) el.scrollLeft += 8
    const dx = e.clientX - p.x + el.scrollLeft - p.scroll
    p.to = landing(p.rects, p.from, dx)
    setDrag({ from: p.from, dx, to: p.to, stride: p.stride })
  }
  const endDrag = (drop: boolean): void => {
    const p = press.current
    press.current = null
    if (!p?.on) return
    // The click that follows the release isn't a page switch.
    swallowClick.current = true
    setTimeout(() => (swallowClick.current = false), 0)
    setDrag(null)
    const tabs = useStore.getState().tabs
    const from = tabs.findIndex((t) => t.id === p.id)
    if (!drop || from < 0 || p.to === from) return
    const order = [...tabs]
    const [moved] = order.splice(from, 1)
    order.splice(p.to, 0, moved)
    // Show the new order now; main confirms it with tabs:changed.
    useStore.setState({ tabs: order })
    void window.api.tabsReorder(order.map((t) => t.id))
  }
  // Escape puts a dragged tab back.
  useEffect(() => {
    if (!drag) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      endDrag(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  /** Where tab i is drawn while another is dragged */
  const shift = (i: number): number => {
    if (!drag) return 0
    const { from, to, dx, stride } = drag
    if (i === from) return dx
    if (from < to && i > from && i <= to) return -stride
    if (to < from && i >= to && i < from) return stride
    return 0
  }

  // Does the list overflow? Then a ▾ lists all pages.
  const [over, setOver] = useState(false)
  const [menu, setMenu] = useState(false)
  useEffect(() => {
    const el = list.current
    if (!el) return
    const check = (): void => setOver(el.scrollWidth > el.clientWidth + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [tabs])
  useEffect(() => {
    if (!menu) return
    const close = (e: Event): void => {
      if (
        e instanceof KeyboardEvent
          ? e.key === 'Escape'
          : !(e.target as Element).closest('.tab-more')
      )
        setMenu(false)
    }
    window.addEventListener('mousedown', close, true)
    window.addEventListener('keydown', close, true)
    return () => {
      window.removeEventListener('mousedown', close, true)
      window.removeEventListener('keydown', close, true)
    }
  }, [menu])

  return (
    <div className="tab-strip" role="tablist" aria-label="Pages">
      <div className="tab-list" ref={list}>
        {tabs.map((t, i) => (
          <div
            className="tab-item"
            key={t.id}
            data-active={t.id === active ? '1' : '0'}
            data-drag={drag ? (drag.from === i ? 'moving' : 'aside') : undefined}
            style={drag ? { transform: `translateX(${shift(i)}px)` } : undefined}
          >
            <button
              role="tab"
              aria-selected={t.id === active}
              className="tab"
              data-mode={t.mode}
              onPointerDown={(e) => onPress(e, t.id, i)}
              onPointerMove={onMove}
              onPointerUp={() => endDrag(true)}
              onPointerCancel={() => endDrag(false)}
              onLostPointerCapture={() => endDrag(true)}
              title={`${MODE_NAME[t.mode]} · ${t.name}\n${t.doc ?? t.folder ?? t.cwd}${
                STATE_TEXT[states[i]] ? `\n${STATE_TEXT[states[i]]}` : ''
              }\nCtrl+${i + 1} · drag to move`}
              onClick={() => {
                if (!swallowClick.current) switchTab(t.id)
              }}
            >
              <span className="tab-mode" aria-hidden="true">
                {MODE_MARK[t.mode]}
              </span>
              <span className="tab-dot" data-state={states[i]} aria-hidden="true" />
              <span className="tab-name">{t.name}</span>
            </button>
            <button
              className="tab-close"
              aria-label={`Close ${t.name}`}
              title="Close page (Ctrl+W) · the session stays in Sessions"
              onClick={() => void closeTab(t.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      {(over || menu) && (
        <div className="tab-more">
          <button
            className="tab-more-btn"
            aria-label="All pages"
            aria-expanded={menu}
            title="All pages"
            onClick={() => setMenu((m) => !m)}
          >
            ▾
          </button>
          {menu && (
            <div className="tab-menu" role="listbox" aria-label="All pages">
              {tabs.map((t, i) => (
                <button
                  key={t.id}
                  role="option"
                  aria-selected={t.id === active}
                  className="tab-menu-item"
                  onClick={() => {
                    switchTab(t.id)
                    setMenu(false)
                  }}
                >
                  <span className="tab-mode" aria-hidden="true">
                    {MODE_MARK[t.mode]}
                  </span>
                  <span className="tab-dot" data-state={states[i]} aria-hidden="true" />
                  <span className="tab-name">{t.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <button
        className="tab-new"
        aria-label="New page"
        title="New page: open a session or create one (Ctrl+T)"
        onClick={() => useStore.getState().setNewPageOpen(true)}
      >
        +
      </button>
    </div>
  )
}
