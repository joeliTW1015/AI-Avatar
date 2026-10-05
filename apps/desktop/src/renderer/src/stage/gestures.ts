import * as THREE from 'three'
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm'

/**
 * Procedural gestures layered on top of the idle animation, so every VRM gets them without
 * extra animation files. Angles are degrees in normalized-bone space (VRM rest = T-pose,
 * character faces +Z): +X pitch looks down, +Y yaw turns to the character's left, +Z roll
 * tilts the head toward the character's right shoulder.
 */

type Euler = [number, number, number]
type Pose = Partial<Record<VRMHumanBoneName, Euler>>

export type GestureName = 'nod' | 'shake' | 'bow' | 'lookDown'

const bell = (t: number): number => Math.sin(Math.PI * Math.min(1, Math.max(0, t)))
const ease = (t: number): number => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, t)))
/** Rise over `a`, hold, fall over the last `a` of the unit interval. */
const hold = (t: number, a: number): number => Math.min(ease(t / a), ease((1 - t) / a))
const clamp01 = (t: number): number => Math.min(1, Math.max(0, t))

/**
 * One nod over t ∈ [0, 1]: a dip over the first 38% that starts and ends softly (no hard
 * stop at the bottom), a slightly slower return that overshoots upward by 8%, then settles.
 */
export function nodCurve(t: number): number {
  const u = clamp01(t)
  if (u < 0.38) return ease(u / 0.38)
  if (u < 0.8) return 1 - 1.08 * ease((u - 0.38) / 0.42)
  return -0.08 * (1 - ease((u - 0.8) / 0.2))
}

/** Share of a nod or bow taken by each bone (the head lags a little behind the neck). */
const NOD_SPLIT = { upperChest: 0.1, neck: 0.3, head: 0.6 }
/** Head lag behind the neck, as a fraction of a 1 s gesture */
const HEAD_LAG = 0.06

/** One-shot gestures: duration in seconds and the offset pose at normalized time t ∈ [0, 1]. */
const GESTURES: Record<GestureName, { duration: number; pose: (t: number) => Pose }> = {
  // A small acknowledging nod and a softer second one; spread down the neck, the head
  // following a beat later, with a touch of turn and tilt so it is not a mechanical dip.
  nod: {
    duration: 1.4,
    pose: (t) => {
      const at = (u: number): number =>
        u < 0.55 ? nodCurve(u / 0.55) * 8 : nodCurve((u - 0.55) / 0.45) * 4.5
      const lead = at(t)
      const head = at(t - HEAD_LAG / 1.4)
      return {
        upperChest: [lead * NOD_SPLIT.upperChest, 0, 0],
        neck: [lead * NOD_SPLIT.neck, 0.4 * bell(t), 0],
        head: [head * NOD_SPLIT.head, 1.2 * bell(t), -0.9 * bell(t)]
      }
    }
  },
  // A shake that starts at once and dies away; the head rolls a little with each turn.
  shake: {
    duration: 1.3,
    pose: (t) => {
      const swing = (u: number): number =>
        Math.sin(clamp01(u) * Math.PI * 3.5) * 10 * Math.pow(1 - clamp01(u), 1.3) * ease(u / 0.12)
      const neck = swing(t + 0.03)
      const head = swing(t)
      return {
        head: [1.5 * bell(t), head * 0.65, -head * 0.12],
        neck: [0, neck * 0.35, 0]
      }
    }
  },
  bow: {
    duration: 2,
    pose: (t) => {
      const b = hold(t, 0.4)
      return {
        spine: [4.5 * b, 0, 0],
        chest: [3.5 * b, 0, 0],
        neck: [3.5 * b, 0, 0],
        head: [4.5 * b, 0, 0]
      }
    }
  },
  lookDown: {
    duration: 2.2,
    pose: (t) => {
      const b = hold(t, 0.25)
      return { head: [16 * b, 0, -4 * b], neck: [6 * b, 0, 0] }
    }
  }
}

/** Sustained "thinking" pose while Claude works: head tilt, right fist near the chin. */
const THINK_HEAD: Pose = { head: [7, -8, 7], neck: [3, -3, 2] }
/**
 * Arm directions (world-aligned normalized space) for the fist-under-chin pose. The rest
 * direction of every right-arm bone is -X.
 */
const THINK_ARM: [VRMHumanBoneName, THREE.Vector3][] = [
  // Elbow forward of the torso (so it clears the clothes), forearm up to the chin.
  ['rightUpperArm', new THREE.Vector3(0.1, -0.55, 0.83)],
  ['rightLowerArm', new THREE.Vector3(0.42, 0.88, -0.2)],
  ['rightHand', new THREE.Vector3(0.3, 0.75, -0.6)]
]
/** Loose fist: local curl (+Z rotation bends right-hand fingers toward the palm), in degrees. */
const THINK_CURL: [VRMHumanBoneName, number][] = (
  ['Index', 'Middle', 'Ring', 'Little'] as const
).flatMap((f) => [
  [`right${f}Proximal`, 55],
  [`right${f}Intermediate`, 70],
  [`right${f}Distal`, 45]
]) as [VRMHumanBoneName, number][]
/** While busy: think for THINK_ON seconds, rest for THINK_OFF, repeat. */
const THINK_ON = 7
const THINK_OFF = 18

/** Neck share of a head turn, and its spring (Hz) */
const NECK_SHARE = 0.35
const NECK_HZ = 1.6
/** Head roll per radian of turn (tilts toward the side it turns to) */
const TURN_ROLL = 0.12
/** Talking sway amplitude at full loudness (degrees) */
const SWAY_DEG = 1.2

const REST = new THREE.Vector3(-1, 0, 0)
const DEG = Math.PI / 180
const tmpQ = new THREE.Quaternion()
const tmpE = new THREE.Euler()

function thinkArmTargets(): Map<VRMHumanBoneName, THREE.Quaternion> {
  const out = new Map<VRMHumanBoneName, THREE.Quaternion>()
  let parentWorld = new THREE.Quaternion()
  for (const [bone, dir] of THINK_ARM) {
    const world = new THREE.Quaternion().setFromUnitVectors(REST, dir.clone().normalize())
    out.set(bone, parentWorld.clone().invert().multiply(world))
    parentWorld = world
  }
  for (const [bone, deg] of THINK_CURL)
    out.set(bone, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), deg * DEG))
  return out
}

export class Gestures {
  private active: { name: GestureName; t: number } | null = null
  private thinkWeight = 0
  private busyTime = 0
  private armTargets = thinkArmTargets()
  /** Extra head yaw/pitch (radians) from cursor following, applied with the gestures. */
  readonly look = { yaw: 0, pitch: 0 }
  /** Extra head pitch (radians) from speech rhythm (SpeechMotion). */
  speechPitch = 0
  /** Head roll from speech (radians), e.g. a questioning tilt */
  speechRoll = 0
  /** How animated the head is while talking (0 silent – 1 loud), for a slow living sway */
  speechLevel = 0
  private sway = 0
  private swayT = Math.random() * 100
  /** The neck takes part of a head turn, later and slower (its own spring) */
  private neckYaw = 0
  private neckVel = 0

  constructor(private vrm: VRM) {}

  static has(name: string): name is GestureName {
    return name in GESTURES
  }

  play(name: GestureName): void {
    this.active = { name, t: 0 }
  }

  /**
   * Call after the mixer, before vrm.update(). Offsets are relative to the animated pose, so the
   * caller restores that pose before the next mixer update.
   */
  apply(dt: number, busy: boolean, arms = true): void {
    // Think pose cycles while busy and fades out when work stops.
    this.busyTime = busy ? this.busyTime + dt : 0
    const cycle = this.busyTime % (THINK_ON + THINK_OFF)
    const want = busy && cycle < THINK_ON && !this.active ? 1 : 0
    this.thinkWeight += (want - this.thinkWeight) * Math.min(1, dt * 2.2)

    const pose: Pose = {}
    const add = (p: Pose, w: number): void => {
      for (const [bone, e] of Object.entries(p) as [VRMHumanBoneName, Euler][]) {
        const cur = pose[bone] ?? [0, 0, 0]
        pose[bone] = [cur[0] + e[0] * w, cur[1] + e[1] * w, cur[2] + e[2] * w]
      }
    }
    if (this.thinkWeight > 0.001) add(THINK_HEAD, this.thinkWeight)
    if (this.active) {
      const g = GESTURES[this.active.name]
      this.active.t += dt / g.duration
      if (this.active.t >= 1) this.active = null
      else add(g.pose(this.active.t), 1)
    }
    // The neck carries a share of the turn on a slower spring; the head the rest, tilting a
    // little toward the side it turns to.
    const w = 2 * Math.PI * NECK_HZ
    const steps = Math.max(1, Math.ceil(dt / 0.01))
    for (let i = 0; i < steps; i++) {
      const h = dt / steps
      this.neckVel +=
        (w * w * (this.look.yaw * NECK_SHARE - this.neckYaw) - 2 * w * this.neckVel) * h
      this.neckYaw += this.neckVel * h
    }
    // While talking, a slow sway (a few incommensurate sines) keeps the head alive.
    this.swayT += dt
    this.sway += (this.speechLevel - this.sway) * Math.min(1, dt * 2)
    const s = this.sway * SWAY_DEG
    const T = this.swayT * 2 * Math.PI
    const swayYaw = (s * (Math.sin(T * 0.23) + 0.5 * Math.sin(T * 0.51 + 1.3))) / 1.5
    const swayPitch = (s * 0.7 * (Math.sin(T * 0.31 + 0.7) + 0.5 * Math.sin(T * 0.67))) / 1.5
    const swayRoll = s * 0.8 * Math.sin(T * 0.19 + 2.1)
    const headYaw = this.look.yaw - this.neckYaw
    add(
      {
        head: [
          (this.look.pitch + this.speechPitch) / DEG + swayPitch,
          headYaw / DEG + swayYaw,
          (this.speechRoll - this.look.yaw * TURN_ROLL) / DEG + swayRoll
        ],
        neck: [0, this.neckYaw / DEG, 0]
      },
      1
    )

    const h = this.vrm.humanoid
    for (const [bone, e] of Object.entries(pose) as [VRMHumanBoneName, Euler][]) {
      const node = h.getNormalizedBoneNode(bone)
      if (!node) continue
      tmpQ.setFromEuler(tmpE.set(e[0] * DEG, e[1] * DEG, e[2] * DEG))
      node.quaternion.multiply(tmpQ)
    }
    if (arms && this.thinkWeight > 0.001) {
      for (const [bone, q] of this.armTargets) {
        const node = h.getNormalizedBoneNode(bone)
        node?.quaternion.slerp(q, this.thinkWeight)
      }
    }
  }
}
