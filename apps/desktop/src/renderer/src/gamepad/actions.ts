/**
 * What the controller does, by context: mostly the keys the app already understands (Enter,
 * Escape, arrows, Ctrl+Enter, Ctrl+M, Ctrl+Tab), dispatched where the focus is, plus a few direct
 * calls (Sessions, Settings, music, the camera, the study reader's zoom and scrolling).
 */
import type { PadAction } from '../../../shared/gamepad'
import { activePage, useStore } from '../store/store'
import { current, focusEl, focusFirst, move, scrollerOf, type Dir } from './nav'

interface ViewerLike {
  orbitBy(dx: number, dy: number): void
  dollyBy(f: number): void
  resetView(): void
}
const viewer = (): ViewerLike | null =>
  (window as unknown as { __viewer?: ViewerLike }).__viewer ?? null

/** A key press at the focused element (window listeners see it too) */
function key(k: string, mods: { ctrl?: boolean; shift?: boolean } = {}): boolean {
  const target = (document.activeElement as HTMLElement | null) ?? document.body
  const init = {
    key: k,
    code: k.length === 1 ? `Key${k.toUpperCase()}` : k,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    bubbles: true,
    cancelable: true
  }
  const ok = target.dispatchEvent(new KeyboardEvent('keydown', init))
  target.dispatchEvent(new KeyboardEvent('keyup', init))
  return ok
}

const isText = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  !!el &&
  (el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement &&
      !['checkbox', 'radio', 'range', 'button', 'submit', 'color', 'file'].includes(el.type)))

/** The permission dial is up (it takes arrows / Enter / Escape itself) */
const dialOpen = (): boolean => !!document.querySelector('.dial')

/** The study reader is on screen */
const readerShown = (): boolean => !!document.querySelector('.study-reader')

/** The focused group's document box in the study reader */
function readerDoc(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('.reader-group[data-focus="1"] .reader-doc') ??
    document.querySelector<HTMLElement>('.reader-doc')
  )
}

/** Set an input's value the way React notices (native setter + input event). */
function setValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

const moved = (): void => void window.dispatchEvent(new Event('pad-moved'))

export function navigate(dir: Dir): void {
  if (dialOpen()) {
    key({ up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }[dir])
    return
  }
  const el = current()
  // Sliders and choices change with left / right.
  if (
    el instanceof HTMLInputElement &&
    el.type === 'range' &&
    (dir === 'left' || dir === 'right')
  ) {
    const step = Number(el.step) || 1
    const v = Math.min(
      Number(el.max),
      Math.max(Number(el.min), Number(el.value) + (dir === 'right' ? step : -step))
    )
    setValue(el, String(Math.round(v / step) * step))
    return
  }
  if (el instanceof HTMLSelectElement && (dir === 'left' || dir === 'right')) {
    const i = Math.min(
      el.options.length - 1,
      Math.max(0, el.selectedIndex + (dir === 'right' ? 1 : -1))
    )
    if (i !== el.selectedIndex) setValue(el, el.options[i].value)
    return
  }
  if (move(dir)) moved()
}

/** A bound button was pressed. `value`: how far (triggers). */
export function runAction(action: PadAction, value: number): void {
  const st = useStore.getState()
  switch (action) {
    case 'confirm': {
      if (dialOpen()) return void key('Enter')
      const el = current()
      if (!el) {
        if (focusFirst()) moved()
        return
      }
      if (el instanceof HTMLSelectElement) {
        setValue(el, el.options[(el.selectedIndex + 1) % el.options.length].value)
        return
      }
      // A text field: Enter (sends the chat input, confirms a search box).
      if (isText(el)) return void key('Enter')
      el.click()
      return
    }
    case 'back': {
      const el = document.activeElement
      // Leave a text field with something typed in it first (an empty one — the search box a
      // panel opens with — just closes the panel).
      if (isText(el) && el.value) {
        ;(el as HTMLElement).blur()
        return
      }
      key('Escape')
      return
    }
    case 'mic':
      key('m', { ctrl: true })
      return
    case 'sessions':
      st.setSessionsOpen(!st.sessionsOpen)
      return
    case 'prevPage':
    case 'nextPage':
      if (st.tabs.length > 1) key('Tab', { ctrl: true, shift: action === 'prevPage' })
      return
    case 'zoomIn':
    case 'zoomOut':
      zoomStep(action === 'zoomIn', value, true)
      return
    case 'music':
      void window.api.musicControl('toggle')
      return
    case 'menu': {
      // Plan review / questions: their main button (Ctrl+Enter).
      if (document.querySelector('.plan-review, .ask-form'))
        return void key('Enter', { ctrl: true })
      const el = document.activeElement
      if (isText(el) && el.value.trim()) return void key('Enter')
      st.setSettingsOpen(!st.settingsOpen)
      return
    }
    case 'focusInput': {
      const input = document.querySelector<HTMLTextAreaElement>('.input-shell textarea, textarea')
      if (input) {
        focusEl(input)
        moved()
      }
      return
    }
    case 'resetCamera':
      viewer()?.resetView()
      return
  }
}

let zoomNext = 0
/** Zoom the study file (a step, then repeating while held) or move the camera (smoothly). */
function zoomStep(inward: boolean, value: number, first: boolean, dt = 0): void {
  const page = activePage(useStore.getState())
  if (page?.mode === 'study' && readerShown()) {
    const now = performance.now()
    if (!first && now < zoomNext) return
    zoomNext = now + (first ? 420 : 160)
    readerDoc()?.dispatchEvent(
      new WheelEvent('wheel', {
        deltaY: inward ? -100 : 100,
        ctrlKey: true,
        bubbles: true,
        cancelable: true
      })
    )
    return
  }
  if (!first) viewer()?.dollyBy((inward ? -1 : 1) * value * dt * 1.4)
}

/** A bound button is held down (every frame). */
export function holdAction(action: PadAction, value: number, dt: number): void {
  if (action === 'zoomIn' || action === 'zoomOut') zoomStep(action === 'zoomIn', value, false, dt)
}

/** Right stick: scroll what has the focus (or the study file), else turn the camera. */
export function rightStick(x: number, y: number, dt: number): void {
  const speed = 1400 * dt
  const doc = readerShown()
    ? (readerDoc()?.querySelector<HTMLElement>('.pdf-box, .md-box, .code-box, .img-box') ?? null)
    : null
  const box = scrollerOf(document.activeElement) ?? doc
  if (box) {
    box.scrollBy({ left: x * speed, top: y * speed })
    return
  }
  viewer()?.orbitBy(x * dt * 2.4, y * dt * 1.6)
}
