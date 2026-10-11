/**
 * The game controller, read with the Gamepad API while this window has focus: picks the pad in
 * use (ignoring dongles that also register as joysticks), turns raw layouts into the standard
 * one, and drives the app — navigation, bound actions, the right stick, rumble.
 */
import type { AppSettings } from '../../../shared/types'
import { DEFAULT_BINDINGS, type PadAction } from '../../../shared/gamepad'
import { voiceLevel } from '../stage/voiceLevel'
import { useStore } from '../store/store'
import { play } from '../hud/sfx'
import { runAction, holdAction, navigate, rightStick } from './actions'
import type { Dir } from './nav'

type PadSettings = AppSettings['ui']['gamepad']

/** One frame of the pad in use, standard layout */
export interface PadFrame {
  id: string
  mapping: string
  /** 17 buttons (0…1) */
  buttons: number[]
  /** LX LY RX RY (-1…1) */
  axes: [number, number, number, number]
}

const PRESS = 0.5
const TRIGGER_PRESS = 0.3
const NAV_DEAD = 0.55
const STICK_DEAD = 0.15
const REPEAT_DELAY = 380
const REPEAT_EVERY = 90
const SPEECH_EVERY = 100

let settings: PadSettings | null = null
let raf = 0
let running = false
let lastFrame = 0
/** Pads that had input, by index → when */
const activity = new Map<number, number>()
let activeIndex = -1
let prev: number[] = []
let navHeld: { dir: Dir; next: number } | null = null
let lastSpeech = 0
let missingSince = 0
const frameSubs = new Set<(f: PadFrame | null) => void>()
let capture: ((button: number) => void) | null = null

/**
 * Raw trigger axes seen at rest (-1), by pad index. Until then they read 0: an axis resting at 0
 * (a keyboard dongle that also registers as a joystick) would otherwise be a half-held trigger.
 */
const trigRest = new Map<number, [boolean, boolean]>()

/** Linux evdev order of xpad-style pads (no standard mapping): button / axis → standard */
function normalize(gp: Gamepad): PadFrame {
  const v = (b: GamepadButton | undefined): number => b?.value ?? (b?.pressed ? 1 : 0)
  if (gp.mapping === 'standard') {
    const buttons = Array.from({ length: 17 }, (_, i) => v(gp.buttons[i]))
    const a = gp.axes
    return {
      id: gp.id,
      mapping: 'standard',
      buttons,
      axes: [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0]
    }
  }
  const b = gp.buttons
  const a = gp.axes
  // Triggers come as axes from -1 (released) to 1 on most raw layouts.
  const rest = trigRest.get(gp.index) ?? [false, false]
  if ((a[2] ?? 0) < -0.9) rest[0] = true
  if ((a[5] ?? 0) < -0.9) rest[1] = true
  trigRest.set(gp.index, rest)
  const trig = (x: number | undefined, seen: boolean): number =>
    x === undefined || !seen ? 0 : Math.max(0, (x + 1) / 2)
  const hx = a[6] ?? 0
  const hy = a[7] ?? 0
  const buttons = [
    v(b[0]),
    v(b[1]),
    v(b[2]),
    v(b[3]),
    v(b[4]),
    v(b[5]),
    trig(a[2], rest[0]),
    trig(a[5], rest[1]),
    v(b[6]),
    v(b[7]),
    v(b[9]),
    v(b[10]),
    hy < -0.5 ? 1 : 0,
    hy > 0.5 ? 1 : 0,
    hx < -0.5 ? 1 : 0,
    hx > 0.5 ? 1 : 0,
    v(b[8])
  ]
  return {
    id: gp.id,
    mapping: gp.mapping || 'raw',
    buttons,
    axes: [a[0] ?? 0, a[1] ?? 0, a[3] ?? 0, a[4] ?? 0]
  }
}

/** Real controllers: enough buttons and axes (USB receivers for keyboards also show up as pads). */
const usable = (gp: Gamepad | null): gp is Gamepad =>
  !!gp && gp.connected && gp.buttons.length >= 10 && gp.axes.length >= 4

const busy = (gp: Gamepad): boolean =>
  gp.buttons.some((b) => b.pressed || b.value > 0.5) || gp.axes.some((x) => Math.abs(x) > 0.6)

/**
 * The pad in use: the one with the latest input among the usable ones. Pads that never had any
 * input (dongles registered as joysticks, left behind when the real pad goes) are not counted.
 */
function pick(): Gamepad | null {
  const all = [...(navigator.getGamepads?.() ?? [])].filter(usable)
  const now = performance.now()
  for (const gp of all) if (busy(gp)) activity.set(gp.index, now)
  const pads = all.filter((gp) => activity.has(gp.index))
  if (!pads.length) return null
  let best = pads.find((p) => p.index === activeIndex) ?? pads[0]
  for (const gp of pads)
    if ((activity.get(gp.index) ?? -1) > (activity.get(best.index) ?? -1)) best = gp
  activeIndex = best.index
  return best
}

/** The raw pad in use (for rumble) */
const rawPad = (): Gamepad | null => {
  const gp = navigator.getGamepads?.()[activeIndex]
  return usable(gp ?? null) ? gp! : null
}

/** Rumble the pad in use (scaled by the strength setting); `force` ignores the switches (test). */
export function rumble(ms: number, weak: number, strong: number, force = false): void {
  const r = settings?.rumble
  if (!force && (!settings?.enabled || !r?.enabled)) return
  const k = r?.strength ?? 0.6
  const act = rawPad()?.vibrationActuator as
    { playEffect?: (t: string, p: Record<string, number>) => Promise<unknown> } | undefined
  void act
    ?.playEffect?.('dual-rumble', {
      startDelay: 0,
      duration: ms,
      weakMagnitude: Math.min(1, weak * k),
      strongMagnitude: Math.min(1, strong * k)
    })
    ?.catch(() => {})
}

/** The next button press goes to `cb` instead of the app (rebinding in Settings); null cancels. */
export function captureNext(cb: ((button: number) => void) | null): void {
  capture = cb
}

/** Every frame of the pad (Settings' live diagram); returns an unsubscribe. */
export function onPadFrame(cb: (f: PadFrame | null) => void): () => void {
  frameSubs.add(cb)
  return () => frameSubs.delete(cb)
}

const pressedAt = (f: PadFrame, i: number): boolean =>
  f.buttons[i] > (i === 6 || i === 7 ? TRIGGER_PRESS : PRESS)

/** Something happened on the pad: the UI is now driven by it (focus ring, hints). */
function padInput(): void {
  const st = useStore.getState()
  if (!st.padMode) st.setPadMode(true)
  document.documentElement.dataset.input = 'pad'
  window.dispatchEvent(new Event('pad-input'))
}

function navDir(f: PadFrame): Dir | null {
  if (pressedAt(f, 12)) return 'up'
  if (pressedAt(f, 13)) return 'down'
  if (pressedAt(f, 14)) return 'left'
  if (pressedAt(f, 15)) return 'right'
  const [x, y] = f.axes
  if (Math.max(Math.abs(x), Math.abs(y)) < NAV_DEAD) return null
  return Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : y > 0 ? 'down' : 'up'
}

function bindings(): Record<PadAction, number> {
  return { ...DEFAULT_BINDINGS, ...settings?.bindings }
}

function tick(now: number): void {
  raf = requestAnimationFrame(tick)
  const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000)
  lastFrame = now
  const gp = pick()
  const st = useStore.getState()
  if (!gp) {
    // Pads drop out of the list for a moment while reconnecting: wait before saying it is gone.
    if (st.pad && !missingSince) missingSince = now
    if (st.pad && now - missingSince > 1500) {
      st.pushToast({ label: 'CONTROLLER', detail: `Disconnected: ${st.pad.name}`, tone: 'info' })
      st.setPad(null)
      st.setPadMode(false)
      delete document.documentElement.dataset.input
    }
    for (const cb of frameSubs) cb(null)
    prev = []
    return
  }
  missingSince = 0
  const f = normalize(gp)
  if (st.pad?.id !== f.id) {
    const name = f.id.replace(/\s*\(.*$/, '').trim() || 'Controller'
    st.setPad({ id: f.id, name, mapping: f.mapping })
    st.pushToast({ label: 'CONTROLLER', detail: `${name} connected`, tone: 'info' })
  }
  for (const cb of frameSubs) cb(f)
  if (!settings?.enabled) {
    prev = f.buttons
    return
  }

  const was = (i: number): boolean => (prev[i] ?? 0) > (i === 6 || i === 7 ? TRIGGER_PRESS : PRESS)
  const b = bindings()
  const byButton = new Map<number, PadAction>()
  for (const [action, i] of Object.entries(b) as [PadAction, number][]) byButton.set(i, action)

  // Presses (edges)
  for (let i = 0; i < f.buttons.length; i++) {
    if (!pressedAt(f, i) || was(i)) continue
    padInput()
    if (capture) {
      if (i >= 12 && i <= 15) continue
      const cb = capture
      capture = null
      cb(i)
      rumble(40, 0.5, 0.2)
      continue
    }
    const action = byButton.get(i)
    if (settings.rumble.press && !(i >= 12 && i <= 15))
      rumble(
        action === 'confirm' || action === 'back' ? 45 : 25,
        0.45,
        action === 'confirm' || action === 'back' ? 0.3 : 0.08
      )
    if (action) runAction(action, f.buttons[i])
  }
  // Held actions (zoom with the triggers)
  for (const [i, action] of byButton) if (pressedAt(f, i)) holdAction(action, f.buttons[i], dt)

  // Navigation with repeat (D-pad or left stick)
  const dir = capture ? null : navDir(f)
  if (dir) {
    if (!navHeld || navHeld.dir !== dir) {
      navHeld = { dir, next: now + REPEAT_DELAY }
      padInput()
      if (settings.rumble.press) rumble(20, 0.3, 0)
      navigate(dir)
    } else if (now >= navHeld.next) {
      navHeld.next = now + REPEAT_EVERY
      navigate(dir)
    }
  } else navHeld = null

  // Right stick: scroll or turn the camera
  const [, , rx, ry] = f.axes
  const mag = Math.hypot(rx, ry)
  if (mag > STICK_DEAD) {
    padInput()
    const k = (mag - STICK_DEAD) / (1 - STICK_DEAD) / mag
    rightStick(rx * k, ry * k * (settings.invertY ? -1 : 1), dt * settings.stickSpeed)
  }

  // Rumble with her voice
  if (settings.rumble.enabled && settings.rumble.speech && now - lastSpeech > SPEECH_EVERY) {
    lastSpeech = now
    const v = voiceLevel()
    if (v > 0.03) rumble(SPEECH_EVERY + 20, Math.min(1, v * 1.4), Math.min(1, v * 0.6))
  }
  prev = f.buttons
}

function start(): void {
  if (running) return
  running = true
  lastFrame = 0
  raf = requestAnimationFrame(tick)
}

function stop(): void {
  running = false
  cancelAnimationFrame(raf)
  navHeld = null
  prev = []
}

let started = false
/**
 * Start reading the controller in this window (once). It runs while the window has focus (the
 * Gamepad API gives nothing to background windows anyway).
 */
export function initController(): void {
  if (started) return
  started = true
  if (document.hasFocus()) start()
  window.addEventListener('focus', start)
  window.addEventListener('blur', stop)
  window.addEventListener('gamepadconnected', () => document.hasFocus() && start())
  // Indexes are reused: a pad plugged in later starts with no input and no trigger rest seen.
  window.addEventListener('gamepaddisconnected', (e) => {
    activity.delete(e.gamepad.index)
    trigRest.delete(e.gamepad.index)
  })
  // Back to mouse / keyboard: the focus ring and hints go.
  const leave = (): void => {
    if (!useStore.getState().padMode) return
    useStore.getState().setPadMode(false)
    delete document.documentElement.dataset.input
  }
  let mx = -1
  let my = -1
  window.addEventListener('mousemove', (e) => {
    if (mx >= 0 && Math.hypot(e.clientX - mx, e.clientY - my) > 4) leave()
    mx = e.clientX
    my = e.clientY
  })
  window.addEventListener('keydown', (e) => e.isTrusted && leave(), true)
  window.addEventListener('mousedown', (e) => e.isTrusted && leave(), true)
  // Requests that need the user, and the alarm: a firm buzz.
  useStore.subscribe((s, p) => {
    if (s.permissions.length > p.permissions.length) rumble(220, 0.7, 0.6)
    if (s.alarmHere && !p.alarmHere) rumble(500, 0.8, 0.8)
  })
  // Focus moving by pad: the menu's hover tick.
  window.addEventListener('pad-moved', () => play('hover'))
}

export function configureController(s: PadSettings | undefined): void {
  settings = s ?? null
}
