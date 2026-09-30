// Expression handling adapted from semperai/amica (MIT, © 2023 Semper AI, pixiv Inc.)
// src/features/emoteController/{expressionController,autoBlink}.ts

import type { VRMExpressionManager } from '@pixiv/three-vrm'
import type { Emotion } from '../../../shared/types'
import { VISEMES, type Visemes } from './lipSync'

/** Blink timing (seconds): lids close fast, hold briefly, open more slowly. */
const BLINK_CLOSE = 0.07
const BLINK_HOLD = [0.03, 0.05]
const BLINK_OPEN = 0.17
/** Gap between spontaneous blinks: 1.5 s plus an exponential tail (about 16 a minute). */
const BLINK_GAP_MIN = 1.5
const BLINK_GAP_MEAN_EXTRA = 2.2
const BLINK_GAP_MAX = 8
const PARTIAL_CHANCE = 0.12
const DOUBLE_CHANCE = 0.1
/** Lids follow the gaze: extra closure looking down, lidUp looking up (radians for full effect). */
const LID_DOWN_MAX = 0.25
const LID_DOWN_AT = 0.35
const LID_UP_AT = 0.3

const rand = (a: number, b: number): number => a + Math.random() * (b - a)
const ease = (x: number): number => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)))

/** One eyelid closure curve at a time, plus the schedule of spontaneous blinks. */
class Blinker {
  private phase: 'open' | 'closing' | 'hold' | 'opening' = 'open'
  private t = 0
  private hold = 0.04
  private amp = 1
  private next = BLINK_GAP_MIN
  private queued = false
  /** Current closure 0–1 */
  lid = 0

  get blinking(): boolean {
    return this.phase !== 'open'
  }

  trigger(amp = 1): void {
    if (this.phase !== 'open') return
    this.phase = 'closing'
    this.t = 0
    this.amp = amp
    this.hold = rand(BLINK_HOLD[0], BLINK_HOLD[1])
  }

  update(dt: number, spontaneous: boolean): number {
    this.t += dt
    switch (this.phase) {
      case 'open':
        this.next -= dt
        if (this.queued && this.next <= 0) {
          this.queued = false
          this.trigger(1)
        } else if (spontaneous && this.next <= 0) {
          const partial = Math.random() < PARTIAL_CHANCE
          this.trigger(partial ? rand(0.5, 0.7) : 1)
          this.queued = !partial && Math.random() < DOUBLE_CHANCE
        }
        this.lid = 0
        break
      case 'closing':
        this.lid = this.amp * ease(this.t / BLINK_CLOSE)
        if (this.t >= BLINK_CLOSE) [this.phase, this.t] = ['hold', 0]
        break
      case 'hold':
        this.lid = this.amp
        if (this.t >= this.hold) [this.phase, this.t] = ['opening', 0]
        break
      case 'opening':
        this.lid = this.amp * (1 - ease(this.t / BLINK_OPEN))
        if (this.t >= BLINK_OPEN) {
          this.phase = 'open'
          this.lid = 0
          // A double blink follows quickly; otherwise wait a natural, irregular gap.
          this.next = this.queued
            ? 0.12
            : Math.min(
                BLINK_GAP_MAX,
                BLINK_GAP_MIN - Math.log(1 - Math.random()) * BLINK_GAP_MEAN_EXTRA
              )
        }
        break
    }
    return this.lid
  }
}
/** Idle micro-expressions: a faint smile now and then so the face never freezes. */
const MICRO_GAP_MIN = 7
const MICRO_GAP_MAX = 16
const MICRO = [
  { name: 'happy', weight: 0.16 },
  { name: 'relaxed', weight: 0.1 }
]

type Target = { name: string; weight: number } | null

/** Which VRM expression (and weight) each narrator emotion maps to. */
const EMOTION_MAP: Record<Emotion, Target> = {
  neutral: null,
  // Custom expressions (Chloe has them); models without them use FALLBACK.
  thinking: { name: 'pensive', weight: 0.5 },
  pensive: { name: 'pensive', weight: 0.85 },
  uneasy: { name: 'uneasy', weight: 0.85 },
  happy: { name: 'happy', weight: 0.8 },
  sad: { name: 'sad', weight: 0.7 },
  angry: { name: 'angry', weight: 0.6 },
  surprised: { name: 'surprised', weight: 0.5 },
  relaxed: { name: 'relaxed', weight: 0.7 }
}
/** For models without the custom expressions. VRM0 "relaxed" is often a closed-eye smile, so no. */
const FALLBACK: Partial<Record<Emotion, Target>> = {
  thinking: null,
  pensive: null,
  uneasy: { name: 'sad', weight: 0.4 }
}
const EXPRESSION_NAMES = ['happy', 'sad', 'angry', 'surprised', 'relaxed', 'uneasy', 'pensive']
/** An emotion holds this long after she stops talking, then fades over EMOTION_FADE… */
const EMOTION_HOLD = 6
const EMOTION_FADE = 2.5
/** …down to this share of its weight (a smile lingers faintly; other moods clear). */
const RESIDUAL: Partial<Record<Emotion, number>> = { happy: 0.2, relaxed: 0.3 }

/**
 * Blends emotion, blink and mouth. Emotions fade in/out instead of snapping, and blinking
 * pauses while a strong expression holds the eyes.
 */
export class ExpressionController {
  private emotion: Emotion = 'neutral'
  private weights = new Map<string, number>()
  private blinker = new Blinker()
  /** Eye pitch in radians (positive = looking up), for lids that follow the gaze. */
  private gazePitch = 0
  private mouth: Visemes = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }
  private micro: { name: string; weight: number; until: number } | null = null
  private microTimer = MICRO_GAP_MIN
  private clock = 0
  /** Seconds since she last talked or the emotion changed (drives the fade back to neutral). */
  private quietFor = 0
  private brow = 0

  private names = new Map<string, string>()

  constructor(private em: VRMExpressionManager) {
    // VRM0 models may expose some emotions only as custom, capitalized expressions (e.g. "Surprised").
    for (const n of [...EXPRESSION_NAMES, 'blink', 'blinkHalf', 'lidUp', 'browUp', ...VISEMES]) {
      const cap = n[0].toUpperCase() + n.slice(1)
      const found = em.getExpression(n) ? n : em.getExpression(cap) ? cap : null
      if (found) this.names.set(n, found)
    }
  }

  private set(name: string, v: number): void {
    const real = this.names.get(name)
    if (real) this.em.setValue(real, v)
  }

  setEmotion(e: Emotion): void {
    this.emotion = e
    this.quietFor = 0
  }

  /** Brow raise 0–1 (speech emphasis). */
  setBrow(v: number): void {
    this.brow = v
  }

  /** Blink now (a pause in speech, a gaze shift), unless a blink is already under way. */
  blinkNow(amp = 1): void {
    this.blinker.trigger(amp)
  }

  setGazePitch(radians: number): void {
    this.gazePitch = radians
  }

  private target(): Target {
    const t = EMOTION_MAP[this.emotion]
    return t && !this.names.has(t.name) ? (FALLBACK[this.emotion] ?? null) : t
  }

  /** Mouth shapes; a shape the model lacks falls back to "aa". */
  setMouth(v: Visemes): void {
    this.mouth = v
  }

  update(dt: number): void {
    this.clock += dt
    const target = this.target()
    const talking = VISEMES.some((v) => this.mouth[v] > 0.05)
    this.quietFor = talking ? 0 : this.quietFor + dt
    const fade = Math.min(1, Math.max(0, (this.quietFor - EMOTION_HOLD) / EMOTION_FADE))
    const residual = RESIDUAL[this.emotion] ?? 0
    const emotionScale = 1 - fade * (1 - residual)

    // A faint smile now and then, only on a calm, silent face.
    this.microTimer -= dt
    const calm = !target || emotionScale < 0.35
    if (this.micro && (this.clock > this.micro.until || !calm || talking)) this.micro = null
    if (!this.micro && this.microTimer <= 0) {
      this.microTimer = MICRO_GAP_MIN + Math.random() * (MICRO_GAP_MAX - MICRO_GAP_MIN)
      if (calm && !talking) {
        const m = MICRO[Math.floor(Math.random() * MICRO.length)]
        this.micro = { ...m, until: this.clock + 1 + Math.random() }
      }
    }

    // Fade every emotion expression toward its target weight.
    for (const name of EXPRESSION_NAMES) {
      const goal =
        target && target.name === name
          ? target.weight * emotionScale
          : this.micro?.name === name
            ? this.micro.weight
            : 0
      const cur = this.weights.get(name) ?? 0
      const next = cur + (goal - cur) * Math.min(1, dt * 6)
      this.weights.set(name, next)
      this.set(name, next)
    }

    const strong =
      target !== null &&
      target.weight * emotionScale >= 0.6 &&
      !['relaxed', 'pensive', 'uneasy'].includes(target.name)
    // Eyelids: the blink curve plus a little extra closure when looking down.
    const blink = this.blinker.update(dt, !strong)
    const down = Math.min(1, Math.max(0, -this.gazePitch / LID_DOWN_AT)) * LID_DOWN_MAX
    const lid = Math.min(1, blink + down * (1 - blink))
    if (this.names.has('blinkHalf')) {
      // Piecewise between two baked poses so the lid follows the eyeball's curve.
      this.set('blinkHalf', lid <= 0.5 ? lid / 0.5 : (1 - lid) / 0.5)
      this.set('blink', lid <= 0.5 ? 0 : (lid - 0.5) / 0.5)
    } else {
      this.set('blink', lid)
    }
    const up = Math.min(1, Math.max(0, this.gazePitch / LID_UP_AT))
    this.set('lidUp', up * 0.8 * (1 - lid))

    this.set('browUp', this.brow)

    // Mouth: open a little less when an emotion is already shaping the face.
    const scale = target && emotionScale > 0.5 ? 0.6 : 0.72
    let aa = this.mouth.aa
    for (const v of VISEMES) {
      if (v === 'aa') continue
      if (this.names.has(v)) this.set(v, this.mouth[v] * scale)
      else aa += this.mouth[v]
    }
    this.set('aa', Math.min(1, aa) * scale)
  }
}
