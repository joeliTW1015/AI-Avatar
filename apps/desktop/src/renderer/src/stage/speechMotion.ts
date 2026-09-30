/**
 * Face and head motion that follows the rhythm of speech, driven by the loudness envelope:
 * stressed syllables (sudden rises) get a brow flash and/or a small nod, pauses inside a
 * phrase may get a blink, and the end of a phrase gets a slight settling nod.
 */

const DEG = Math.PI / 180
/** Rise of the fast envelope over the slow one that counts as a stressed syllable. */
const STRESS_RISE = 0.18
const STRESS_MIN_LEVEL = 0.35
const PAUSE_BLINK_AFTER = 0.25
/** Gaze aversion: people often look away as they start talking, and glance off at pauses. */
const ONSET_AVERT_CHANCE = 0.6
const PAUSE_AVERT_CHANCE = 0.2

interface Pulse {
  t: number
  dur: number
  amp: number
}

/** Bell-shaped 0→1→0 over the pulse's duration. */
const bell = (p: Pulse): number => (p.t < p.dur ? Math.sin((Math.PI * p.t) / p.dur) * p.amp : 0)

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

  private avertLeft = 0
  /** Where the eyes glance while speaking (offset from the user, metres at the camera plane) */
  readonly avert = { x: 0, y: 0 }
  /** Brow raise 0–1 */
  brow = 0
  /** Extra head pitch in radians (positive = down) */
  pitch = 0

  private glance(seconds: number, up: number): void {
    this.avertLeft = seconds
    this.avert.x = (Math.random() < 0.5 ? -1 : 1) * (0.14 + Math.random() * 0.08)
    this.avert.y = up + (Math.random() - 0.5) * 0.04
  }

  /** Returns true when this frame should trigger a blink. */
  update(dt: number, level: number, speaking: boolean): boolean {
    let blink = false
    this.fast += (level - this.fast) * Math.min(1, dt * 25)
    this.slow += (level - this.slow) * Math.min(1, dt * 3)
    this.cooldown -= dt

    if (speaking && !this.wasSpeaking && Math.random() < ONSET_AVERT_CHANCE) {
      // Starting to speak: look up or aside for a moment, then back to the user.
      this.glance(0.4 + Math.random() * 0.5, Math.random() < 0.5 ? 0.12 : 0.02)
    }
    if (speaking) {
      this.talkingFor += dt
      if (
        this.cooldown <= 0 &&
        this.fast > STRESS_MIN_LEVEL &&
        this.fast - this.slow > STRESS_RISE
      ) {
        const strength = Math.min(1, (this.fast - this.slow) / 0.4)
        if (Math.random() < 0.55)
          this.browPulse = { t: 0, dur: 0.4 + Math.random() * 0.15, amp: 0.3 + 0.3 * strength }
        if (Math.random() < 0.5)
          this.nodPulses.push({ t: 0, dur: 0.38, amp: (2 + 1.8 * strength) * DEG })
        this.cooldown = 0.5 + Math.random() * 0.4
      }
      if (level < 0.05) {
        this.silentFor += dt
        if (!this.pauseBlinked && this.silentFor > PAUSE_BLINK_AFTER) {
          this.pauseBlinked = true
          blink = Math.random() < 0.45
          if (Math.random() < PAUSE_AVERT_CHANCE) this.glance(0.3 + Math.random() * 0.2, 0.04)
        }
      } else {
        this.silentFor = 0
        this.pauseBlinked = false
      }
    } else if (this.wasSpeaking && this.talkingFor > 1) {
      // End of a phrase: settle with a slight nod.
      this.nodPulses.push({ t: 0, dur: 0.55, amp: 3 * DEG })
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
    let pitch = 0
    for (const p of this.nodPulses) {
      p.t += dt
      pitch += bell(p)
    }
    this.nodPulses = this.nodPulses.filter((p) => p.t < p.dur)
    this.pitch = pitch
    return blink
  }
}
