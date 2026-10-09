// Expression handling adapted from semperai/amica (MIT, © 2023 Semper AI, pixiv Inc.)
// src/features/emoteController/{expressionController,autoBlink}.ts

import type { VRMExpressionManager } from '@pixiv/three-vrm'
import type { Emotion } from '../../../shared/types'
import { VISEMES, type Viseme, type Visemes } from './lipSync'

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
  { name: 'relaxed', weight: 0.1 },
  // A one-sided smile: a knowing look rather than a polite one.
  { name: 'smirkL', weight: 0.18 },
  { name: 'smirkR', weight: 0.18 }
]
/** One-sided shapes mixed in so expressions are never perfectly symmetric */
const SIDED = ['happyL', 'happyR', 'browUpL', 'browUpR', 'smirkL', 'smirkR']
/** How lopsided a smile may get (share moved to one side) and a brow flash */
const SMILE_BIAS = 0.25
const BROW_BIAS = 0.4
/** Consonant shapes a model lacks borrow a vowel (null: the jaw alone does it) */
const SHAPE_FALLBACK: Partial<Record<Viseme, Viseme | null>> = {
  PP: null,
  FF: 'ih',
  TH: 'ih',
  DD: 'ih',
  kk: 'aa',
  CH: 'ou',
  SS: 'ee',
  RR: 'ou'
}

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
  private mouth = Object.fromEntries(VISEMES.map((v) => [v, 0])) as Visemes
  /** The character's mouth size (character.json `mouth`) */
  mouthGain = 1
  /** Which side the current emotion leans to (−1…1, share moved to happyL/R) */
  private bias = 0
  private browBias = 0
  private micro: { name: string; weight: number; until: number } | null = null
  private microTimer = MICRO_GAP_MIN
  private clock = 0
  /** Seconds since she last talked or the emotion changed (drives the fade back to neutral). */
  private quietFor = 0
  private brow = 0

  private names = new Map<string, string>()

  constructor(private em: VRMExpressionManager) {
    // VRM0 models may expose some emotions only as custom, capitalized expressions (e.g. "Surprised").
    for (const n of [
      ...EXPRESSION_NAMES,
      'blink',
      'blinkHalf',
      'lidUp',
      'browUp',
      ...VISEMES,
      ...SIDED
    ]) {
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
    if (e !== this.emotion) this.bias = (Math.random() * 2 - 1) * SMILE_BIAS
    this.emotion = e
    this.quietFor = 0
  }

  /** Brow raise 0–1 (speech emphasis); each new flash leans to a random side. */
  setBrow(v: number): void {
    if (v > 0.02 && this.brow <= 0.02) this.browBias = (Math.random() * 2 - 1) * BROW_BIAS
    this.brow = v
  }

  /**
   * How present the current mood still is (1 while talking or just after, fading to 0 about 6 s
   * after she stops). Mood-driven glances follow it, so the eyes relax when the face does.
   */
  moodLevel = 0

  /** Current smile weight (for couplings like the cheek lift in FaceRig) */
  get smile(): number {
    const smirk = Math.max(this.weights.get('smirkL') ?? 0, this.weights.get('smirkR') ?? 0)
    return (this.weights.get('happy') ?? 0) + smirk * 0.5
  }

  /** Set an expression, moving `bias` of it to the one-sided version when the model has it. */
  private setSided(name: string, v: number, bias: number): void {
    const side = `${name}${bias > 0 ? 'L' : 'R'}`
    if (!this.names.has(side) || !bias) return this.set(name, v)
    this.set(name, v * (1 - Math.abs(bias)))
    this.set(side, v * Math.abs(bias))
    this.set(`${name}${bias > 0 ? 'R' : 'L'}`, 0)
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
    this.moodLevel = target ? emotionScale : 0

    // A faint smile now and then, only on a calm, silent face.
    this.microTimer -= dt
    const calm = !target || emotionScale < 0.35
    if (this.micro && (this.clock > this.micro.until || !calm || talking)) this.micro = null
    if (!this.micro && this.microTimer <= 0) {
      this.microTimer = MICRO_GAP_MIN + Math.random() * (MICRO_GAP_MAX - MICRO_GAP_MIN)
      if (calm && !talking) {
        const options = MICRO.filter((m) => this.names.has(m.name))
        const m = options[Math.floor(Math.random() * options.length)]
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
      if (name === 'happy') this.setSided(name, next, this.bias)
      else this.set(name, next)
    }
    for (const name of ['smirkL', 'smirkR']) {
      const goal = this.micro?.name === name ? this.micro.weight : 0
      const cur = this.weights.get(name) ?? 0
      const next = cur + (goal - cur) * Math.min(1, dt * 4)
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

    this.setSided('browUp', this.brow, this.browBias)

    // Lip shapes (the jaw is FaceRig's): a little smaller when an emotion already shapes the mouth.
    const scale = target && emotionScale > 0.5 ? 0.7 : 0.85
    const out = Object.fromEntries(VISEMES.map((v) => [v, 0])) as Visemes
    for (const v of VISEMES) {
      const to = this.names.has(v) ? v : SHAPE_FALLBACK[v]
      if (to && this.names.has(to)) out[to] += this.mouth[v]
    }
    for (const v of VISEMES) this.set(v, Math.min(1, out[v]) * scale * this.mouthGain)
  }
}
