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

/** One-shot gestures: duration in seconds and the offset pose at normalized time t ∈ [0, 1]. */
const GESTURES: Record<GestureName, { duration: number; pose: (t: number) => Pose }> = {
  // Two small nods, the second softer.
  nod: {
    duration: 1.1,
    pose: (t) => {
      const p = t < 0.5 ? bell(t / 0.5) * 11 : bell((t - 0.5) / 0.5) * 7
      return { head: [p, 0, 0], neck: [p * 0.4, 0, 0] }
    }
  },
  shake: {
    duration: 1.2,
    pose: (t) => {
      const y = Math.sin(t * Math.PI * 4) * 9 * bell(t)
      return { head: [2 * bell(t), y, 0], neck: [0, y * 0.4, 0] }
    }
  },
  bow: {
    duration: 1.8,
    pose: (t) => {
      const b = hold(t, 0.35)
      return {
        spine: [9 * b, 0, 0],
        chest: [7 * b, 0, 0],
        neck: [6 * b, 0, 0],
        head: [8 * b, 0, 0]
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
    add(
      {
        head: [(this.look.pitch + this.speechPitch) / DEG, this.look.yaw / DEG, 0],
        neck: [0, (this.look.yaw / DEG) * 0.4, 0]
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
