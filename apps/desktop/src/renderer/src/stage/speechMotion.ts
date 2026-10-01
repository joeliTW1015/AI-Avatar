/**
 * Face and head motion that follows the rhythm of speech. Stressed syllables get a brow flash
 * and/or a small nod: picked from pitch peaks when the voice pitch is known (phoneme lip sync),
 * otherwise from sudden loudness rises. Pauses may get a blink or a breath (nostril flare); the
 * end of a phrase gets a settling nod when the pitch falls, or a head tilt and raised brows when
 * it rises like a question.
 */

import { nodCurve } from './gestures'

const DEG = Math.PI / 180
/** Rise of the fast envelope over the slow one that counts as a stressed syllable. */
const STRESS_RISE = 0.18
const STRESS_MIN_LEVEL = 0.35
const PAUSE_BLINK_AFTER = 0.25
/** Gaze aversion: people often look away as they start talking, and glance off at pauses. */
const ONSET_AVERT_CHANCE = 0.6
const PAUSE_AVERT_CHANCE = 0.2
/** Pitch: a stressed peak rises this many semitones over the speaker's running median */
const PEAK_ST = 2
/** Phrase-final pitch movement (semitones over the last ~0.3 s) that reads as a question / a close */
const RISE_ST = 3
const FALL_ST = -3
const MEDIAN_WINDOW = 150

interface Pulse {
  t: number
  dur: number
  amp: number
}

/** Bell-shaped 0→1→0 over the pulse's duration. */
const bell = (p: Pulse): number => (p.t < p.dur ? Math.sin((Math.PI * p.t) / p.dur) * p.amp : 0)
/** A nod: quick dip, slower return with a small rebound (see gestures.nodCurve). */
const nod = (p: Pulse): number => (p.t < p.dur ? nodCurve(p.t / p.dur) * p.amp : 0)
/** Stressed syllables mostly get a brow flash; a nod only now and then, never in quick succession. */
const NOD_CHANCE = 0.2
const NOD_GAP_S = 2.5

export class SpeechMotion {
  private fast = 0
  private slow = 0
  private cooldown = 0
  private silentFor = 0
  private talkingFor = 0
  private wasSpeaking = false
  private pauseBlinked = false
  private browPulse: Pulse = { t: 1, dur: 1, amp: 0 }
  private nodPulses: Pulse[] = []
  private lastNodAt = -Infinity

  private avertLeft = 0
  /** Where the eyes glance while speaking (offset from the user, metres at the camera plane) */
  readonly avert = { x: 0, y: 0 }
  /** Brow raise 0–1 */
  brow = 0
  /** Extra head pitch in radians (positive = down) */
  pitch = 0
  /** Extra head roll in radians (a questioning tilt) */
  roll = 0
  /** Nostril flare 0–1 (a breath before speaking, a strong stress) */
  flare = 0
  private rollPulse: Pulse = { t: 1, dur: 1, amp: 0 }
  private flarePulse: Pulse = { t: 1, dur: 1, amp: 0 }
  private rollSign = 1
  /** Recent voiced pitch in semitones (for the median) and the last ~0.4 s with times */
  private semis: number[] = []
  private recent: { t: number; st: number }[] = []
  private clock = 0
  /** Pitch rising toward a peak (stress fires on the way down) */
  private rising = false
  private peakSt = -Infinity

  private glance(seconds: number, up: number): void {
    this.avertLeft = seconds
    this.avert.x = (Math.random() < 0.5 ? -1 : 1) * (0.14 + Math.random() * 0.08)
    this.avert.y = up + (Math.random() - 0.5) * 0.04
  }

  private median(): number {
    const sorted = [...this.semis].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)] ?? 0
  }

  private stress(strength: number): void {
    if (Math.random() < 0.55)
      this.browPulse = { t: 0, dur: 0.4 + Math.random() * 0.15, amp: 0.3 + 0.3 * strength }
    if (Math.random() < NOD_CHANCE) this.addNod(0.45, (1.5 + 1.3 * strength) * DEG)
    if (strength > 0.7 && Math.random() < 0.4) this.flarePulse = { t: 0, dur: 0.25, amp: 0.6 }
    this.cooldown = 0.9 + Math.random() * 0.5
  }

  /** Queue a nod unless one happened within NOD_GAP_S. */
  private addNod(dur: number, amp: number): void {
    if (this.clock - this.lastNodAt < NOD_GAP_S) return
    this.lastNodAt = this.clock
    this.nodPulses.push({ t: 0, dur, amp })
  }

  /** Pitch movement over the last ~0.3 s of voiced speech (semitones), or 0 when unknown. */
  private finalSlope(): number {
    const r = this.recent.filter((p) => p.t > this.clock - 0.6)
    if (r.length < 6) return 0
    const end = r.slice(-3).reduce((a, p) => a + p.st, 0) / 3
    const from = r.filter((p) => p.t < r[r.length - 1].t - 0.25)
    if (!from.length) return 0
    return end - from.slice(-3).reduce((a, p) => a + p.st, 0) / Math.min(3, from.length)
  }

  /** Phrase boundary (a pause or the end): question tilt, closing nod, or nothing. */
  private phraseEnd(final: boolean): void {
    const slope = this.finalSlope()
    if (slope > RISE_ST) {
      this.rollSign = Math.random() < 0.5 ? -1 : 1
      this.rollPulse = { t: 0, dur: 0.9, amp: 3 * DEG }
      this.browPulse = { t: 0, dur: 0.7, amp: 0.45 }
    } else if (final) {
      // Only the end of the whole line gets a settling nod (pauses inside it don't).
      this.addNod(0.6, (slope < FALL_ST ? 2.6 : 2.2) * DEG)
    }
    this.recent = []
  }

  /**
   * `hz`: voice pitch now (null when unvoiced or unknown). Returns true when this frame should
   * trigger a blink.
   */
  update(dt: number, level: number, speaking: boolean, hz: number | null = null): boolean {
    let blink = false
    this.clock += dt
    this.fast += (level - this.fast) * Math.min(1, dt * 25)
    this.slow += (level - this.slow) * Math.min(1, dt * 3)
    this.cooldown -= dt
    // Pitch in semitones over the speaker's running median.
    let rel: number | null = null
    if (hz && speaking) {
      const st = 12 * Math.log2(hz / 100)
      this.semis.push(st)
      if (this.semis.length > MEDIAN_WINDOW) this.semis.shift()
      this.recent.push({ t: this.clock, st })
      if (this.recent.length > 60) this.recent.shift()
      if (this.semis.length > 20) rel = st - this.median()
    }

    if (speaking && !this.wasSpeaking && Math.random() < ONSET_AVERT_CHANCE) {
      // Starting to speak: look up or aside for a moment, then back to the user.
      this.glance(0.4 + Math.random() * 0.5, Math.random() < 0.5 ? 0.12 : 0.02)
    }
    if (speaking) {
      this.talkingFor += dt
      if (rel !== null) {
        // Stress at a pitch peak: fire as the pitch turns down from a high enough top.
        if (rel > this.peakSt) {
          this.peakSt = rel
          this.rising = true
        } else if (this.rising && rel < this.peakSt - 0.5) {
          if (this.peakSt > PEAK_ST && this.cooldown <= 0 && this.fast > STRESS_MIN_LEVEL * 0.7)
            this.stress(Math.min(1, (this.peakSt - PEAK_ST) / 4 + 0.3))
          this.rising = false
          this.peakSt = rel
        }
      } else if (
        this.semis.length <= 20 &&
        this.cooldown <= 0 &&
        this.fast > STRESS_MIN_LEVEL &&
        this.fast - this.slow > STRESS_RISE
      ) {
        this.stress(Math.min(1, (this.fast - this.slow) / 0.4))
      }
      if (level < 0.05) {
        this.silentFor += dt
        if (!this.pauseBlinked && this.silentFor > PAUSE_BLINK_AFTER) {
          this.pauseBlinked = true
          blink = Math.random() < 0.45
          if (Math.random() < PAUSE_AVERT_CHANCE) this.glance(0.3 + Math.random() * 0.2, 0.04)
          this.phraseEnd(false)
          this.peakSt = -Infinity
        }
      } else {
        // Speaking again after a real pause: a breath shows in the nostrils.
        if (this.silentFor > 0.35) this.flarePulse = { t: 0, dur: 0.3, amp: 0.5 }
        this.silentFor = 0
        this.pauseBlinked = false
      }
    } else if (this.wasSpeaking && this.talkingFor > 1) {
      // End of the line: question tilt or a settling nod.
      this.phraseEnd(true)
    }
    if (!speaking) this.talkingFor = 0
    this.wasSpeaking = speaking

    this.avertLeft -= dt
    // Back to the user when the glance is over or she has stopped talking.
    if (this.avertLeft <= 0 || !speaking) {
      if (this.avert.x || this.avert.y) blink = blink || Math.random() < 0.35
      this.avert.x = 0
      this.avert.y = 0
    }

    this.browPulse.t += dt
    this.brow = bell(this.browPulse)
    this.rollPulse.t += dt
    this.roll = bell(this.rollPulse) * this.rollSign
    this.flarePulse.t += dt
    this.flare = bell(this.flarePulse)
    let pitch = 0
    for (const p of this.nodPulses) {
      p.t += dt
      pitch += nod(p)
    }
    this.nodPulses = this.nodPulses.filter((p) => p.t < p.dur)
    this.pitch = pitch
    return blink
  }
}
