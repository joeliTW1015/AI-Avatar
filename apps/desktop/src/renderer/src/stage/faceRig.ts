import * as THREE from 'three'
import type { VRM } from '@pixiv/three-vrm'

/**
 * Face bones driven at runtime, on top of the baked expressions: the jaw turns about its hinge
 * (a blended shape key can only slide vertices in a straight line), the mouth corners and lower
 * lip follow it the way `jaw_open()` in xps_to_glb.py bakes them, and a few small couplings that
 * a fixed set of shapes can't express. Offsets are in model space (x = her left, y = up,
 * z = forward), metres; models without these bones are left alone.
 */
export const FACE = {
  /** Jaw angle at full opening (degrees) */
  jawMax: 12,
  /** Spring for the jaw: natural frequency (Hz) and damping ratio (< 1 overshoots a little) */
  jawHz: 12,
  jawDamping: 0.8,
  /** Per degree of jaw: corners in and down, lower lip rolled back (jaw_open in xps_to_glb.py) */
  cornerIn: 0.00016,
  cornerDown: 0.0004,
  lowerLipBack: 0.00012,
  /**
   * The lower lip hangs from the jaw as one rigid piece while the corners stay on the skull, so
   * opening the jaw leaves a square step beside each corner. Lower-lip bones near the corners
   * are lifted back up by this share of the jaw's drop there (≈1.1 mm per degree at the lips),
   * and the corner's lower edge goes down a little, for a rounded opening.
   */
  jawDropPerDeg: 0.0011,
  lipTaper: {
    Bip_FaceLipRidge2Out: 0.55,
    Bip_FaceLipRidge1Out: 0.25,
    Bip_FaceLipRidge1In: 0.25,
    Bip_FaceLipBumpLoOut: 0.08,
    Bip_FaceLipBumpLoIn: 0.08
  } as Record<string, number>,
  cornerLowDown: 0.00022,
  /** Extra cheek lift once a smile passes `cheekFrom` (metres at full smile) */
  cheekLift: 0.0012,
  cheekFrom: 0.4,
  /** Nostril flare at a breath or stress (metres) */
  flare: 0.0007,
  /** Random drift of each mouth corner while talking (metres) */
  cornerJitter: 0.00035
}

const CORNERS = ['FaceMouthCornerBase_L', 'FaceMouthCornerBase_R']
const LOWER_LIP = [
  'Bip_FaceLipMiLoOut',
  'Bip_FaceLipBumpLoOut_L',
  'Bip_FaceLipBumpLoOut_R',
  'Bip_FaceLipMiLoIn',
  'Bip_FaceLipBumpLoIn_L',
  'Bip_FaceLipBumpLoIn_R'
]
const TAPERED = Object.keys(FACE.lipTaper).flatMap((b) => [`${b}_L`, `${b}_R`])
const CORNER_LOW = ['Bip_FaceMouthCornerLo_L', 'Bip_FaceMouthCornerLo_R']
const CHEEKS = [
  'Bip_FaceCheekFront00_L',
  'Bip_FaceCheekFront00_R',
  'Bip_FaceCheekFront01_L',
  'Bip_FaceCheekFront01_R'
]
const NOSTRILS = ['Bip_FaceNostrilSide_L', 'Bip_FaceNostrilSide_R']

interface Driven {
  node: THREE.Object3D
  rest: THREE.Vector3
  /** Model space → the bone's parent space (at rest) */
  toLocal: THREE.Quaternion
  /** +1 for _L (her left = +x), −1 for _R, 0 on the centre line */
  side: number
}

export interface FaceInput {
  /** Jaw opening 0–1 */
  jaw: number
  /** Current smile weight 0–1 */
  smile: number
  talking: boolean
  /** Nostril flare 0–1 */
  flare: number
}

const tmp = new THREE.Vector3()
const qJaw = new THREE.Quaternion()
const X = new THREE.Vector3(1, 0, 0)

export class FaceRig {
  private jawNode: THREE.Object3D | null
  private bones = new Map<string, Driven>()
  /** Current jaw angle (degrees) */
  jawAngle = 0
  private jawVel = 0
  private jitter = new Map<string, { v: number; goal: number; t: number }>()
  /** Fixed jaw angle (degrees) for checking the rig; null = driven by speech */
  debugJaw: number | null = null

  constructor(vrm: VRM) {
    this.jawNode = vrm.humanoid.getNormalizedBoneNode('jaw')
    vrm.scene.updateMatrixWorld(true)
    const root = vrm.scene.getWorldQuaternion(new THREE.Quaternion())
    for (const name of [
      ...CORNERS,
      ...LOWER_LIP,
      ...TAPERED,
      ...CORNER_LOW,
      ...CHEEKS,
      ...NOSTRILS
    ]) {
      const node = vrm.scene.getObjectByName(name)
      if (!node?.parent) continue
      const parentQ = node.parent.getWorldQuaternion(new THREE.Quaternion())
      this.bones.set(name, {
        node,
        rest: node.position.clone(),
        toLocal: parentQ.invert().multiply(root),
        side: name.endsWith('_L') ? 1 : name.endsWith('_R') ? -1 : 0
      })
    }
  }

  private move(name: string, x: number, y: number, z: number): void {
    const b = this.bones.get(name)
    if (!b) return
    b.node.position.add(tmp.set(x, y, z).applyQuaternion(b.toLocal))
  }

  /** Small random walk per corner, retargeted every ~0.3–0.8 s. */
  private drift(name: string, dt: number, on: boolean): number {
    let j = this.jitter.get(name)
    if (!j) this.jitter.set(name, (j = { v: 0, goal: 0, t: 0 }))
    j.t -= dt
    if (j.t <= 0) {
      j.t = 0.3 + Math.random() * 0.5
      j.goal = on ? (Math.random() * 2 - 1) * FACE.cornerJitter : 0
    }
    j.v += (j.goal - j.v) * Math.min(1, dt * 4)
    return j.v
  }

  /** Call after the animation mixer and before vrm.update(). */
  update(dt: number, input: FaceInput): void {
    // Jaw spring toward the target angle.
    const goal = this.debugJaw ?? Math.max(0, Math.min(1, input.jaw)) * FACE.jawMax
    if (this.debugJaw !== null) {
      this.jawAngle = goal
      this.jawVel = 0
    } else {
      // Small fixed steps: a stiff spring integrated over a long frame would ring or blow up.
      const w = 2 * Math.PI * FACE.jawHz
      const steps = Math.ceil(Math.min(dt, 0.1) / 0.004)
      const h = Math.min(dt, 0.1) / Math.max(1, steps)
      for (let i = 0; i < steps; i++) {
        this.jawVel += (w * w * (goal - this.jawAngle) - 2 * FACE.jawDamping * w * this.jawVel) * h
        this.jawAngle = Math.max(-1, this.jawAngle + this.jawVel * h)
      }
    }
    const deg = Math.max(0, this.jawAngle)
    if (this.jawNode) {
      this.jawNode.quaternion.multiply(qJaw.setFromAxisAngle(X, THREE.MathUtils.degToRad(deg)))
    }

    for (const b of this.bones.values()) b.node.position.copy(b.rest)
    // Corners follow the jaw down and in; the lower lip rolls back (no hooks, no lip flip).
    for (const name of CORNERS) {
      const side = this.bones.get(name)?.side ?? 0
      const jitter = this.drift(name, dt, input.talking)
      this.move(name, -side * FACE.cornerIn * deg, -FACE.cornerDown * deg + jitter, 0)
    }
    for (const name of LOWER_LIP) this.move(name, 0, 0, -FACE.lowerLipBack * deg)
    for (const name of TAPERED) {
      const k = FACE.lipTaper[name.slice(0, -2)] ?? 0
      this.move(name, 0, k * FACE.jawDropPerDeg * deg, 0)
    }
    for (const name of CORNER_LOW) this.move(name, 0, -FACE.cornerLowDown * deg, 0)
    // A broad smile pushes the cheeks up more than a faint one (non-linear on top of `happy`).
    const s = THREE.MathUtils.smoothstep(input.smile, FACE.cheekFrom, 1)
    for (const name of CHEEKS) this.move(name, 0, FACE.cheekLift * s, FACE.cheekLift * 0.3 * s)
    for (const name of NOSTRILS) {
      const side = this.bones.get(name)?.side ?? 0
      this.move(name, side * FACE.flare * input.flare, 0, 0)
    }
  }
}
