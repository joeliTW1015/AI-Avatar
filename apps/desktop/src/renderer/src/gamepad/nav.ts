/**
 * Spatial focus navigation for the controller: the D-pad / left stick moves the keyboard focus
 * to the nearest control in that direction, within the topmost open overlay (dial, dialog,
 * drawer, popover) or else the whole window.
 */

export type Dir = 'up' | 'down' | 'left' | 'right'

/** Things a controller can land on */
const FOCUSABLE = [
  'button',
  'a[href]',
  'input:not([type=hidden])',
  'select',
  'textarea',
  '[tabindex]',
  '[role=tab]',
  '[role=button]',
  '.tree-row',
  '.file-tab',
  '.search-hit',
  '.quick-item'
].join(',')

/** Overlays that keep the focus inside them, topmost last */
const OVERLAYS = '[role=dialog], .dial, .reader-pop, .sel-bar, .float-card'

const visible = (el: Element): boolean => {
  const r = el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2) return false
  if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false
  const cs = getComputedStyle(el)
  return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05
}

/** The topmost open overlay (the permission dial wins), or the document */
export function scope(): Element {
  const dial = document.querySelector('.dial')
  if (dial && visible(dial)) return dial
  const open = [...document.querySelectorAll(OVERLAYS)].filter(visible)
  return open.at(-1) ?? document.body
}

function candidates(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) =>
      !(el as HTMLButtonElement).disabled &&
      !el.closest('[aria-hidden=true], [inert], .boot-screen') &&
      el.getAttribute('tabindex') !== '-2' &&
      visible(el)
  )
}

const center = (r: DOMRect): { x: number; y: number } => ({
  x: r.left + r.width / 2,
  y: r.top + r.height / 2
})

/** Focus an element (giving plain elements a tabindex first) and bring it into view. */
export function focusEl(el: HTMLElement): void {
  if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1')
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

/** The focused element when it is inside the current scope and something the pad can use */
export function current(): HTMLElement | null {
  const el = document.activeElement as HTMLElement | null
  if (!el || el === document.body) return null
  return scope().contains(el) && visible(el) ? el : null
}

/** Focus the control nearest the scope's top-left (the first press of a direction). */
export function focusFirst(): HTMLElement | null {
  const list = candidates(scope())
  if (!list.length) return null
  const best = list
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left)[0].el
  focusEl(best)
  return best
}

/** Move the focus one step in a direction; returns the newly focused element (null: none). */
export function move(dir: Dir): HTMLElement | null {
  const cur = current()
  if (!cur) return focusFirst()
  const from = cur.getBoundingClientRect()
  const c = center(from)
  let best: HTMLElement | null = null
  let bestScore = Infinity
  for (const el of candidates(scope())) {
    if (el === cur || cur.contains(el) || el.contains(cur)) continue
    const r = el.getBoundingClientRect()
    const p = center(r)
    // Distance along the direction (must be ahead) and sideways (0 when the boxes overlap).
    let along: number
    let side: number
    if (dir === 'left' || dir === 'right') {
      along = dir === 'right' ? r.left - from.right : from.left - r.right
      if ((dir === 'right' ? p.x - c.x : c.x - p.x) <= 1) continue
      // The gap between the boxes sideways, plus a little of the centre offset to break ties.
      side =
        Math.max(0, Math.max(r.top, from.top) - Math.min(r.bottom, from.bottom)) +
        Math.abs(p.y - c.y) * 0.25
    } else {
      along = dir === 'down' ? r.top - from.bottom : from.top - r.bottom
      if ((dir === 'down' ? p.y - c.y : c.y - p.y) <= 1) continue
      side =
        Math.max(0, Math.max(r.left, from.left) - Math.min(r.right, from.right)) +
        Math.abs(p.x - c.x) * 0.25
    }
    const score = Math.max(0, along) + side * 2.5
    if (score < bestScore) {
      bestScore = score
      best = el
    }
  }
  if (best) focusEl(best)
  return best
}

/** The nearest scrollable box around an element (null: none) */
export function scrollerOf(el: Element | null): HTMLElement | null {
  for (let e = el as HTMLElement | null; e && e !== document.body; e = e.parentElement) {
    const cs = getComputedStyle(e)
    if (
      /(auto|scroll)/.test(cs.overflowY + cs.overflowX) &&
      (e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2)
    )
      return e
  }
  return null
}
