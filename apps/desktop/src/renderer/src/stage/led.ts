import * as THREE from 'three'

/**
 * The temple LED of a DBH android: a ring with a bright arc that circles it, trailing a fading
 * tail, over a dim base glow. Speed, tail and flashing follow the avatar's status.
 */
export type LedMode = 'idle' | 'talking' | 'working' | 'listening' | 'alert' | 'error'

interface ModeParams {
  /** Revolutions per second of the bright arc */
  speed: number
  /** How quickly the tail fades behind the arc (higher = shorter) */
  tail: number
  /** Glow of the rest of the ring, 0–1 */
  base: number
  /** Flash frequency in Hz (0 = steady) */
  flash: number
  /** Soft brightness pulse in Hz (0 = none) */
  pulse: number
}

export const MODES: Record<LedMode, ModeParams> = {
  idle: { speed: 0.2, tail: 0.9, base: 0.18, flash: 0, pulse: 0 },
  talking: { speed: 0.35, tail: 1.2, base: 0.22, flash: 0, pulse: 1.5 },
  listening: { speed: 0.6, tail: 1.6, base: 0.15, flash: 0, pulse: 0 },
  working: { speed: 1.0, tail: 2.2, base: 0.1, flash: 0, pulse: 0 },
  alert: { speed: 1.2, tail: 1.8, base: 0.15, flash: 2.5, pulse: 0 },
  error: { speed: 1.2, tail: 1.8, base: 0.15, flash: 3.5, pulse: 0 }
}

/** Where the ring lies in the mesh's local (pre-skinning) space. */
export interface RingFrame {
  center: THREE.Vector3
  u: THREE.Vector3
  v: THREE.Vector3
}

/** Centre and in-plane axes of a ring-shaped geometry (the plane normal is its mean normal). */
export function ringFrame(geo: THREE.BufferGeometry): RingFrame {
  const p = geo.attributes.position
  const n = geo.attributes.normal
  const center = new THREE.Vector3()
  const normal = new THREE.Vector3()
  for (let i = 0; i < p.count; i++) {
    center.x += p.getX(i)
    center.y += p.getY(i)
    center.z += p.getZ(i)
    if (n) normal.add(new THREE.Vector3(n.getX(i), n.getY(i), n.getZ(i)))
  }
  center.divideScalar(p.count)
  if (normal.lengthSq() < 1e-8) normal.set(0, 0, 1)
  normal.normalize()
  const u = new THREE.Vector3(0, 1, 0).cross(normal)
  if (u.lengthSq() < 1e-6) u.set(1, 0, 0).cross(normal)
  u.normalize()
  const v = normal.clone().cross(u).normalize()
  return { center, u, v }
}

/**
 * Patch a material so its glow is masked by the circling arc. "emissive" dims the emissive
 * term (lit model LEDs); "alpha" dims the opacity (the unlit fallback ring).
 */
export class LedAnimator {
  private uniforms = {
    uCenter: { value: new THREE.Vector3() },
    uAxisU: { value: new THREE.Vector3(1, 0, 0) },
    uAxisV: { value: new THREE.Vector3(0, 1, 0) },
    uHead: { value: 0 },
    uTail: { value: 1 },
    uBase: { value: 0.5 },
    uGain: { value: 1 }
  }
  private mode: LedMode = 'idle'
  private time = 0

  constructor(material: THREE.Material, frame: RingFrame, target: 'emissive' | 'alpha') {
    this.uniforms.uCenter.value.copy(frame.center)
    this.uniforms.uAxisU.value.copy(frame.u)
    this.uniforms.uAxisV.value.copy(frame.v)
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms)
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vLedPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLedPos = position;')
      const mask = /* glsl */ `
        vec3 ledD = vLedPos - uCenter;
        float ledAng = atan(dot(ledD, uAxisV), dot(ledD, uAxisU));
        float ledBehind = mod(uHead - ledAng, 6.2831853);
        float ledMask = (uBase + (1.0 - uBase) * exp(-ledBehind * uTail)) * uGain;`
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vLedPos;
          uniform vec3 uCenter, uAxisU, uAxisV;
          uniform float uHead, uTail, uBase, uGain;`
        )
        .replace(
          target === 'emissive' ? '#include <emissivemap_fragment>' : '#include <color_fragment>',
          target === 'emissive'
            ? `#include <emissivemap_fragment>${mask}\ntotalEmissiveRadiance *= ledMask;`
            : `#include <color_fragment>${mask}\ndiffuseColor.a *= ledMask;`
        )
    }
    material.needsUpdate = true
  }

  setMode(mode: LedMode): void {
    this.mode = mode
  }

  update(dt: number): void {
    const m = MODES[this.mode]
    this.time += dt
    const u = this.uniforms
    u.uHead.value = (u.uHead.value + dt * m.speed * Math.PI * 2) % (Math.PI * 2)
    // Ease tail and base toward the mode so switching status doesn't pop.
    const k = Math.min(1, dt * 4)
    u.uTail.value += (m.tail - u.uTail.value) * k
    u.uBase.value += (m.base - u.uBase.value) * k
    let gain = 1
    if (m.flash) gain = Math.sin(this.time * Math.PI * 2 * m.flash) > -0.2 ? 1 : 0.15
    else if (m.pulse) gain = 0.85 + 0.15 * Math.sin(this.time * Math.PI * 2 * m.pulse)
    u.uGain.value = gain
  }
}
