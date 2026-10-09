import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js'
import type { Lighting } from './scenes'

/**
 * The look of Chloe's main menu in Detroit: Become Human — a bright, over-exposed room with
 * tall window light behind her, soft frontal key, strong rim light, haze and bloom.
 * Tuning values are grouped here so they can be adjusted side by side with the references in
 * characters/chloe/reference/.
 */
export const MENU = {
  exposure: 1.0,
  bloom: { strength: 0.25, radius: 0.6, threshold: 0.95 },
  /** Grade: saturation, cool tint, how far blacks are lifted toward white, edge haze */
  grade: { saturation: 0.9, tint: [0.99, 1.0, 1.03], lift: 0.01, haze: 0.06 },
  /** Key light, relative to the head: a little to the upper left so nose, chin and fringe cast soft shadows */
  key: { color: 0xfbfcff, intensity: 1.55, offset: [-0.7, 0.9, 2.0] },
  /** Soft shadows from the key light, over a box around the head and shoulders */
  shadow: {
    enabled: true,
    mapSize: 2048,
    size: 0.8,
    intensity: 0.45,
    bias: -0.0004,
    normalBias: 0.012,
    radius: 5
  },
  /** Ground-truth ambient occlusion: contact shading at the nose, eye sockets, lips, hairline */
  ao: { enabled: true, radius: 0.08, thickness: 0.6, samples: 16, intensity: 0.65 },
  /** Shallow depth of field focused on the face: shoulders, ponytail tips and background soften */
  dof: { enabled: true, aperture: 0.0025, maxblur: 0.006 },
  hemi: { sky: 0xf4f8ff, ground: 0xc8d2dc, intensity: 1.1 },
  rims: [
    { color: 0xffffff, intensity: 2.2, position: [-1.3, 2.1, -1.6] },
    { color: 0xeef6ff, intensity: 1.6, position: [1.4, 1.7, -1.4] }
  ],
  environmentIntensity: 0.7,
  /** Share of the idle animation's sway removed (0 = full motion, 1 = frozen) */
  idleDamp: 0.4,
  /** Same for one-shot motions (greeting, peace sign), which read as large in a close-up */
  oneShotDamp: 0.5,
  /** Small light riding with the camera: the catchlight in her eyes */
  catchlight: { intensity: 0.35, offset: [-0.12, 0.1, 0] },
  /** The temple LED is a faint glow in the menu, not a beacon */
  ledScale: 0.25
}

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    saturation: { value: MENU.grade.saturation },
    tint: { value: new THREE.Vector3(...MENU.grade.tint) },
    lift: { value: MENU.grade.lift },
    haze: { value: MENU.grade.haze },
    hazeColor: { value: new THREE.Vector3(0.93, 0.96, 1.0) }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float saturation, lift, haze;
    uniform vec3 tint, hazeColor;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = c.rgb;
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, saturation) * tint;
      col += lift * (1.0 - clamp(col, 0.0, 1.0));
      // Milky haze toward the frame edges, like the soft glow around the menu shot.
      float d = distance(vUv, vec2(0.5, 0.45));
      col = mix(col, hazeColor, smoothstep(0.35, 0.85, d) * haze);
      gl_FragColor = vec4(col, c.a);
    }`
}

/** Blurred window light: bright upper-left, tall pale columns, a soft horizontal frame line. */
function windowBackground(): THREE.CanvasTexture {
  const w = 1024
  const h = 1024
  const cv = document.createElement('canvas')
  cv.width = w
  cv.height = h
  const g = cv.getContext('2d')!
  const base = g.createLinearGradient(0, 0, w, h)
  base.addColorStop(0, '#fbfdff')
  base.addColorStop(0.45, '#dfeaf2')
  base.addColorStop(1, '#b9cedd')
  g.fillStyle = base
  g.fillRect(0, 0, w, h)
  g.filter = 'blur(38px)'
  // Window columns (bright) and the wall between them (blue-grey).
  const cols: [number, number, string][] = [
    [0.02, 0.1, 'rgba(255,255,255,0.95)'],
    [0.16, 0.05, 'rgba(160,190,210,0.45)'],
    [0.24, 0.09, 'rgba(255,255,255,0.8)'],
    [0.62, 0.07, 'rgba(255,255,255,0.75)'],
    [0.74, 0.06, 'rgba(150,182,204,0.45)'],
    [0.83, 0.1, 'rgba(250,253,255,0.85)'],
    [0.96, 0.05, 'rgba(165,195,215,0.5)']
  ]
  for (const [x, cw, color] of cols) {
    g.fillStyle = color
    g.fillRect(x * w, -40, cw * w, h + 80)
  }
  g.fillStyle = 'rgba(255,255,255,0.7)'
  g.fillRect(-40, h * 0.44, w + 80, h * 0.05)
  g.fillStyle = 'rgba(170,196,214,0.35)'
  g.fillRect(-40, h * 0.52, w + 80, h * 0.12)
  // Glare from the upper left.
  g.filter = 'blur(60px)'
  const glare = g.createRadialGradient(w * 0.08, h * 0.1, 0, w * 0.08, h * 0.1, w * 0.6)
  glare.addColorStop(0, 'rgba(255,255,255,1)')
  glare.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = glare
  g.fillRect(0, 0, w, h)
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** Lights, background, environment and post-processing for the menu look. */
export class MenuLook {
  readonly lights = new THREE.Group()
  readonly background = windowBackground()
  readonly environment: THREE.Texture
  private composer: EffectComposer
  private catchlight: THREE.PointLight
  private key: THREE.DirectionalLight
  private bokeh: BokehPass | null = null
  private hemi: THREE.HemisphereLight
  private rims: THREE.DirectionalLight[] = []
  private bloom: UnrealBloomPass
  private grade: ShaderPass

  constructor(
    renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    camera: THREE.Camera
  ) {
    const key = new THREE.DirectionalLight(MENU.key.color, MENU.key.intensity)
    this.key = key
    const sh = MENU.shadow
    if (sh.enabled) {
      renderer.shadowMap.enabled = true
      renderer.shadowMap.type = THREE.PCFSoftShadowMap
      key.castShadow = true
      key.shadow.mapSize.set(sh.mapSize, sh.mapSize)
      key.shadow.intensity = sh.intensity
      key.shadow.bias = sh.bias
      key.shadow.normalBias = sh.normalBias
      key.shadow.radius = sh.radius
      const cam = key.shadow.camera
      cam.left = cam.bottom = -sh.size / 2
      cam.right = cam.top = sh.size / 2
      cam.near = 0.1
      cam.far = 5
    }
    this.lights.add(key.target)
    this.setFocus(new THREE.Vector3(0, 1.45, 0))
    const hemi = new THREE.HemisphereLight(MENU.hemi.sky, MENU.hemi.ground, MENU.hemi.intensity)
    this.hemi = hemi
    this.lights.add(key, hemi)
    for (const r of MENU.rims) {
      const l = new THREE.DirectionalLight(r.color, r.intensity)
      l.position.set(...(r.position as [number, number, number]))
      this.lights.add(l)
      this.rims.push(l)
    }
    this.catchlight = new THREE.PointLight(0xffffff, MENU.catchlight.intensity, 0, 0)
    this.catchlight.visible = false
    this.lights.visible = false
    scene.add(this.lights)
    camera.add(this.catchlight)
    this.catchlight.position.set(...(MENU.catchlight.offset as [number, number, number]))
    scene.add(camera)

    // Reflections come from the same bright room, so eyes and lips catch window light.
    const pmrem = new THREE.PMREMGenerator(renderer)
    this.background.mapping = THREE.EquirectangularReflectionMapping
    this.environment = pmrem.fromEquirectangular(this.background).texture
    this.background.mapping = THREE.UVMapping
    pmrem.dispose()

    // Multisampled HDR target: keeps anti-aliasing (and alpha-to-coverage hair) with post-processing.
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 })
    this.composer = new EffectComposer(renderer, target)
    this.composer.addPass(new RenderPass(scene, camera))
    if (MENU.ao.enabled) {
      const a = MENU.ao
      const ao = new GTAOPass(scene, camera, 1, 1)
      ao.updateGtaoMaterial({ radius: a.radius, thickness: a.thickness, samples: a.samples })
      ao.blendIntensity = a.intensity
      this.composer.addPass(ao)
      this.withoutHidden(ao)
    }
    if (MENU.dof.enabled) {
      this.bokeh = new BokehPass(scene, camera, {
        focus: 1,
        aperture: MENU.dof.aperture,
        maxblur: MENU.dof.maxblur
      })
      this.composer.addPass(this.bokeh)
      this.withoutHidden(this.bokeh)
    }
    const b = MENU.bloom
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), b.strength, b.radius, b.threshold)
    this.composer.addPass(this.bloom)
    this.grade = new ShaderPass(GradeShader)
    this.composer.addPass(this.grade)
    this.composer.addPass(new OutputPass())
  }

  /** Objects the depth / normal passes (GTAO, lens blur) must not draw */
  private depthHidden = new Set<THREE.Object3D>()

  hideFromDepth(o: THREE.Object3D): void {
    this.depthHidden.add(o)
  }

  /** Run a pass with the depth-hidden objects out of the scene's way. */
  private withoutHidden(pass: GTAOPass | BokehPass): void {
    const render = pass.render.bind(pass)
    pass.render = (...args: Parameters<typeof render>): void => {
      const shown = [...this.depthHidden].filter((o) => o.visible)
      for (const o of shown) o.visible = false
      try {
        render(...args)
      } finally {
        for (const o of shown) o.visible = true
      }
    }
  }

  /** A scene's lights and grade (stage/scenes.ts; mixed during a scene change). */
  applyLighting(l: Lighting): void {
    this.key.color.setHex(l.key.color)
    this.key.intensity = l.key.intensity
    this.hemi.color.setHex(l.hemi.sky)
    this.hemi.groundColor.setHex(l.hemi.ground)
    this.hemi.intensity = l.hemi.intensity
    l.rims.forEach((r, i) => {
      this.rims[i].color.setHex(r.color)
      this.rims[i].intensity = r.intensity
    })
    const u = this.grade.uniforms
    u.tint.value.set(...l.tint)
    u.haze.value = l.haze
    u.hazeColor.value.set(...l.hazeColor)
    this.bloom.strength = l.bloom
    const dof = this.bokeh?.uniforms as Record<string, { value: number }> | undefined
    if (dof) dof.maxblur.value = MENU.dof.maxblur * l.backBlur
  }

  /** Aim the key light (and its shadow box) at the head once the model is loaded. */
  setFocus(head: THREE.Vector3): void {
    this.key.target.position.copy(head)
    this.key.position
      .copy(head)
      .add(new THREE.Vector3(...(MENU.key.offset as [number, number, number])))
  }

  /** Keep the face in focus: distance from the camera to the head, updated every frame. */
  setFocusDistance(d: number): void {
    const u = this.bokeh?.uniforms as Record<string, { value: number }> | undefined
    if (u) u.focus.value = d
  }

  setSize(w: number, h: number): void {
    this.composer.setSize(w, h)
  }

  setEnabled(on: boolean): void {
    this.lights.visible = on
    this.catchlight.visible = on
  }

  render(): void {
    this.composer.render()
  }

  dispose(): void {
    this.scene.remove(this.lights)
    this.catchlight.removeFromParent()
    this.background.dispose()
    this.environment.dispose()
    this.composer.dispose()
  }
}
