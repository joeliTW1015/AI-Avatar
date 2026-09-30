// Expression handling adapted from semperai/amica (MIT, © 2023 Semper AI, pixiv Inc.)
// src/features/emoteController/{expressionController,autoBlink}.ts

import type { VRMExpressionManager } from '@pixiv/three-vrm'
import type { Emotion } from '../../../shared/types'

const BLINK_CLOSE = 0.12
const BLINK_OPEN_MIN = 2.5
const BLINK_OPEN_MAX = 6

/** Which VRM expression (and weight) each narrator emotion maps to. */
const EMOTION_MAP: Record<Emotion, { name: string; weight: number } | null> = {
  neutral: null,
  // VRM0 "relaxed" is often a closed-eye smile, which reads as asleep; keep thinking neutral.
  thinking: null,
  happy: { name: 'happy', weight: 0.8 },
  sad: { name: 'sad', weight: 0.7 },
  angry: { name: 'angry', weight: 0.6 },
  surprised: { name: 'surprised', weight: 0.5 },
  relaxed: { name: 'relaxed', weight: 0.7 }
}

/**
 * Blends emotion, blink and mouth. Emotions fade in/out instead of snapping, and blinking
 * pauses while a strong expression holds the eyes.
 */
export class ExpressionController {
  private emotion: Emotion = 'neutral'
  private weights = new Map<string, number>()
  private blinkTimer = BLINK_OPEN_MAX
  private blinkClosed = false
  private mouth = 0

  private names = new Map<string, string>()

  constructor(private em: VRMExpressionManager) {
    // VRM0 models may expose some emotions only as custom, capitalized expressions (e.g. "Surprised").
    for (const n of ['happy', 'sad', 'angry', 'surprised', 'relaxed', 'aa', 'blink']) {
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
  }

  setMouth(v: number): void {
    this.mouth = v
  }

  update(dt: number): void {
    const target = EMOTION_MAP[this.emotion]
    // Fade every emotion expression toward its target weight.
    for (const { name } of Object.values(EMOTION_MAP).filter(Boolean) as { name: string }[]) {
      const goal = target && target.name === name ? target.weight : 0
      const cur = this.weights.get(name) ?? 0
      const next = cur + (goal - cur) * Math.min(1, dt * 6)
      this.weights.set(name, next)
      this.set(name, next)
    }

    const strong = target !== null && target.weight >= 0.6 && target.name !== 'relaxed'
    this.blinkTimer -= dt
    if (this.blinkTimer <= 0) {
      this.blinkClosed = !this.blinkClosed && !strong
      this.blinkTimer = this.blinkClosed
        ? BLINK_CLOSE
        : BLINK_OPEN_MIN + Math.random() * (BLINK_OPEN_MAX - BLINK_OPEN_MIN)
    }
    this.set('blink', this.blinkClosed ? 1 : 0)

    // Mouth: open less when a strong emotion is already shaping the face.
    this.set('aa', this.mouth * (target ? 0.35 : 0.55))
  }
}
