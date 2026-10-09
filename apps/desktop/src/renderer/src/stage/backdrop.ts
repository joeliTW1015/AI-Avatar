import * as THREE from 'three'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js'
import type { SparkRenderer, SplatMesh } from '@sparkjsdev/spark'
import {
  isSplatScene,
  type SceneId,
  type SceneView,
  type SplatMeta,
  type SplatSceneId
} from '../../../shared/scenes'
import { lookFor, sceneUrl, type Lighting, type SceneLook } from './scenes'
import { HEAD, applyPlacement, loadSplat, scanEnv, sparkModule, type Placement } from './splat'

/** Length of the scene change (s) */
const TRANSITION_S = 1.4
/** The sky sphere rides with the camera, inside its far plane; scans in front of it */
const SKY_RADIUS = 15
/** DBH signal blue (linear), the colour of the scan line */
const EDGE = new THREE.Color(0x4aa3ff)
/**
 * Lens blur of the 3D scans (Spark's own depth of field, focused on her face): the angle of the
 * aperture cone. Kept light — unlike the photos, scans are sharp enough to show — and the lens
 * pass, which sees splats at infinity (they write no depth), blurs them less (Lighting.backBlur).
 */
const SPLAT_APERTURE = 0.002

/** What a scene needs on the GPU while it is shown (or coming in) */
interface Loaded {
  look: SceneLook
  tex: THREE.Texture
  /** 0: 360° photo, 1: flat backdrop in screen space */
  mode: 0 | 1
  env: THREE.Texture
  /** GPU resources this scene made (shared ones — the menu window light, the studio room — are kept) */
  owned: { dispose(): void }[]
  rig?: Rig
  /** A 3D scan: its mesh and where it stands (the Adjust panel moves it live) */
  splat?: { mesh: SplatMesh; placement: Placement }
}

/** What the Adjust panel can change in the scene shown */
export type Adjustable = { id: SceneId } & (
  { kind: 'splat'; placement: Placement } | { kind: 'photo'; center: number; pitch: number }
)

interface Rig {
  group: THREE.Group
  /** Materials with their full opacity, faded in and out with the scene */
  fades: [THREE.Material & { opacity: number }, number][]
  /** Fade anything else (a splat mesh) with the scene: k 0…1 */
  fade?: (k: number) => void
  update?: (dt: number) => void
  dispose: () => void
}

const SkyShader = {
  uniforms: {
    mapA: { value: null as THREE.Texture | null },
    mapB: { value: null as THREE.Texture | null },
    modeA: { value: 1 },
    modeB: { value: 1 },
    viewA: { value: new THREE.Vector2(0.5, 0) },
    viewB: { value: new THREE.Vector2(0.5, 0) },
    blurA: { value: 0 },
    blurB: { value: 0 },
    gainA: { value: 1 },
    gainB: { value: 1 },
    progress: { value: 0 },
    time: { value: 0 },
    resolution: { value: new THREE.Vector2(1, 1) },
    edge: { value: new THREE.Vector3(EDGE.r, EDGE.g, EDGE.b) }
  },
  vertexShader: /* glsl */ `
    varying vec3 vDir;
    void main() {
      vDir = position;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D mapA, mapB;
    uniform float modeA, modeB, blurA, blurB, gainA, gainB, progress, time;
    uniform vec2 viewA, viewB, resolution;
    uniform vec3 edge;
    varying vec3 vDir;
    const float PI = 3.14159265;
    const float SPREAD = 2.0;

    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
    }

    // view.x: the photo's point straight behind her (0…1), view.y: how far up or down to look.
    // Photos come pre-blurred (preblur); blur is unused here but kept for the uniforms' shape.
    vec3 backdrop(sampler2D map, float mode, vec2 view, float blur, float gain, vec2 suv) {
      vec2 uv = suv;
      if (mode < 0.5) {
        // The stage camera is a long lens (22°): a 360° photo seen through it looks magnified,
        // its room or street as big as her head. Spreading the photo over SPREAD times the angle
        // pushes it back to a believable distance (2 keeps the seam behind her continuous).
        vec3 d = normalize(vDir);
        float lon = atan(d.x, -d.z) * SPREAD;
        float lat = clamp(asin(clamp(d.y, -1.0, 1.0)) * SPREAD + view.y, -0.5 * PI, 0.5 * PI);
        uv = vec2(fract(lon / (2.0 * PI) + view.x), lat / PI + 0.5);
      }
      return textureLod(map, uv, 0.0).rgb * gain;
    }

    void main() {
      vec2 suv = gl_FragCoord.xy / resolution;
      vec3 col = backdrop(mapA, modeA, viewA, blurA, gainA, suv);
      if (progress > 0.0) {
        // A scan line climbs the frame; the new scene is below it. Its edge is ragged (noise),
        // glows signal blue, and nearby rows slip sideways for a moment.
        float front = progress * 1.3 - 0.15;
        float y = suv.y + (noise(vec2(suv.x * 18.0, time * 3.0)) - 0.5) * 0.05;
        float dist = front - y;
        float near = exp(-abs(dist) * 45.0);
        float row = floor(suv.y * 70.0);
        vec2 slip = vec2((hash(vec2(row, floor(time * 24.0))) - 0.5) * 0.03 * near, 0.0);
        vec3 next = backdrop(mapB, modeB, viewB, blurB, gainB, suv + slip);
        float inB = step(0.0, dist);
        col = mix(col, next, inB);
        float scan = 0.5 + 0.5 * sin(gl_FragCoord.y * 1.7);
        col += edge * (near * 1.4 + 0.1 * scan * inB * smoothstep(0.3, 0.0, dist));
      }
      gl_FragColor = vec4(col, 1.0);
    }`
}

const BlurShader = {
  uniforms: {
    map: { value: null as THREE.Texture | null },
    dir: { value: new THREE.Vector2() },
    sigma: { value: 1 },
    lod: { value: 0 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D map;
    uniform vec2 dir;
    uniform float sigma, lod;
    varying vec2 vUv;
    void main() {
      // Equal blur in angle: a row near the poles spans fewer degrees, so step wider across it.
      vec2 step = dir;
      step.x /= max(0.15, cos((vUv.y - 0.5) * 3.14159265));
      vec3 sum = vec3(0.0);
      float total = 0.0;
      for (int i = -40; i <= 40; i++) {
        float x = float(i);
        if (abs(x) > 3.0 * sigma) continue;
        vec3 c = textureLod(map, vUv + step * x, lod).rgb;
        // Bright points weigh more, so lights open into bokeh instead of fading out.
        float w = exp(-0.5 * x * x / (sigma * sigma)) *
          (1.0 + 4.0 * smoothstep(0.7, 1.0, dot(c, vec3(0.2126, 0.7152, 0.0722))));
        sum += c * w;
        total += w;
      }
      gl_FragColor = vec4(sum / total, 1.0);
    }`
}

/**
 * Blur a 360° photo once, when its scene loads, into a 2048×1024 texture (Gaussian, in two
 * passes, wrapping round the seam): the lens blur behind her. Doing it per frame (a disc of
 * taps for every pixel) halved the frame rate; a single blurry mip looked blocky.
 * `blur` is log2 of the blur radius in texels of the 4096-wide photo.
 */
function preblur(
  renderer: THREE.WebGLRenderer,
  photo: THREE.Texture,
  blur: number
): THREE.WebGLRenderTarget {
  const w = 2048
  const h = 1024
  const target = (): THREE.WebGLRenderTarget => {
    const t = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      wrapS: THREE.RepeatWrapping,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false
    })
    return t
  }
  const out = target()
  const tmp = target()
  const mat = new THREE.ShaderMaterial({
    ...BlurShader,
    uniforms: THREE.UniformsUtils.clone(BlurShader.uniforms),
    depthTest: false,
    depthWrite: false
  })
  const quad = new FullScreenQuad(mat)
  // Radius in 4096 texels → σ in 2048 texels (a disc of radius R has σ ≈ R/2).
  const sigma = Math.min(13, Math.max(0.5, (2 ** blur * 1.6) / 4))
  const prev = renderer.getRenderTarget()
  const u = mat.uniforms
  u.sigma.value = sigma
  // Pass 1: across, from the full photo (its first mip matches this size).
  u.map.value = photo
  u.lod.value = 1
  u.dir.value.set(1 / w, 0)
  renderer.setRenderTarget(tmp)
  quad.render(renderer)
  // Pass 2: down.
  u.map.value = tmp.texture
  u.lod.value = 0
  u.dir.value.set(0, 1 / h)
  renderer.setRenderTarget(out)
  quad.render(renderer)
  renderer.setRenderTarget(prev)
  quad.dispose()
  mat.dispose()
  tmp.dispose()
  photo.dispose()
  return out
}

const lerpColor = (a: number, b: number, t: number): number =>
  new THREE.Color(a).lerp(new THREE.Color(b), t).getHex()
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/** Lighting between two scenes */
export function mixLight(a: Lighting, b: Lighting, t: number): Lighting {
  const mixRim = (i: 0 | 1): { color: number; intensity: number } => ({
    color: lerpColor(a.rims[i].color, b.rims[i].color, t),
    intensity: lerp(a.rims[i].intensity, b.rims[i].intensity, t)
  })
  return {
    exposure: lerp(a.exposure, b.exposure, t),
    env: lerp(a.env, b.env, t),
    key: {
      color: lerpColor(a.key.color, b.key.color, t),
      intensity: lerp(a.key.intensity, b.key.intensity, t)
    },
    hemi: {
      sky: lerpColor(a.hemi.sky, b.hemi.sky, t),
      ground: lerpColor(a.hemi.ground, b.hemi.ground, t),
      intensity: lerp(a.hemi.intensity, b.hemi.intensity, t)
    },
    rims: [mixRim(0), mixRim(1)],
    tint: a.tint.map((v, i) => lerp(v, b.tint[i], t)) as Lighting['tint'],
    haze: lerp(a.haze, b.haze, t),
    hazeColor: a.hazeColor.map((v, i) => lerp(v, b.hazeColor[i], t)) as Lighting['hazeColor'],
    bloom: lerp(a.bloom, b.bloom, t),
    backBlur: lerp(a.backBlur, b.backBlur, t)
  }
}

/** A soft studio backdrop: a pale glow behind her fading to the edge colour. */
function colorBackdrop([inner, outer]: [string, string]): THREE.CanvasTexture {
  const w = 512
  const cv = document.createElement('canvas')
  cv.width = cv.height = w
  const g = cv.getContext('2d')!
  const grad = g.createRadialGradient(w * 0.5, w * 0.42, 0, w * 0.5, w * 0.5, w * 0.78)
  grad.addColorStop(0, inner)
  grad.addColorStop(1, outer)
  g.fillStyle = grad
  g.fillRect(0, 0, w, w)
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** Stars for the space station: a 360° canvas with a faint galactic band. */
function starfield(): THREE.CanvasTexture {
  const w = 2048
  const h = 1024
  const cv = document.createElement('canvas')
  cv.width = w
  cv.height = h
  const g = cv.getContext('2d')!
  g.fillStyle = '#02040a'
  g.fillRect(0, 0, w, h)
  // Milky band, tilted across the sky.
  g.save()
  g.translate(w / 2, h / 2)
  g.rotate(-0.35)
  g.filter = 'blur(40px)'
  const band = g.createLinearGradient(0, -h * 0.18, 0, h * 0.18)
  band.addColorStop(0, 'rgba(60,70,110,0)')
  band.addColorStop(0.5, 'rgba(90,100,140,0.35)')
  band.addColorStop(1, 'rgba(60,70,110,0)')
  g.fillStyle = band
  g.fillRect(-w, -h * 0.18, w * 2, h * 0.36)
  g.restore()
  let seed = 7
  const rnd = (): number => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  for (let i = 0; i < 3200; i++) {
    const x = rnd() * w
    const y = rnd() * h
    const b = rnd() ** 3
    const r = 0.4 + b * 1.3
    const tint = rnd()
    g.fillStyle =
      tint < 0.15
        ? `rgba(255,214,180,${0.3 + b})`
        : tint < 0.3
          ? `rgba(180,205,255,${0.3 + b})`
          : `rgba(255,255,255,${0.25 + b})`
    g.beginPath()
    g.arc(x, y, r, 0, Math.PI * 2)
    g.fill()
  }
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  return tex
}

/** Opacity fader for every material of a group (rigs come and go with the scan line) */
function fadesOf(group: THREE.Group): Rig['fades'] {
  const out: Rig['fades'] = []
  group.traverse((o) => {
    const m = (o as THREE.Mesh).material as (THREE.Material & { opacity: number }) | undefined
    if (!m || Array.isArray(m)) return
    m.transparent = true
    out.push([m, m.opacity])
  })
  return out
}

function disposeGroup(group: THREE.Group): void {
  group.traverse((o) => {
    const mesh = o as THREE.Mesh
    mesh.geometry?.dispose()
    const m = mesh.material as THREE.Material | undefined
    if (m && !Array.isArray(m)) m.dispose()
  })
  group.removeFromParent()
}

const box = (
  mat: THREE.Material,
  [w, h, d]: [number, number, number],
  [x, y, z]: [number, number, number]
): THREE.Mesh => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat)
  m.position.set(x, y, z)
  return m
}

/**
 * City night: a floor-to-ceiling window behind her (dark mullions, a ceiling LED line, faint
 * reflections on the glass); the skyline is the 360° photo beyond it. Her head is at about
 * (0, 1.45, 0), the camera in front (+z).
 */
function windowRig(): Rig {
  const group = new THREE.Group()
  const frame = new THREE.MeshStandardMaterial({ color: 0x15181d, roughness: 0.45, metalness: 0.6 })
  const z = -2.3
  for (const x of [-3.3, -2.0, -0.78, 0.62, 1.95, 3.3])
    group.add(box(frame, [0.07, 3.2, 0.1], [x, 1.5, z]))
  group.add(box(frame, [8, 0.14, 0.16], [0, 3.05, z])) // head
  group.add(box(frame, [8, 0.1, 0.16], [0, 0.03, z])) // sill
  const led = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.75, 2.0) })
  group.add(box(led, [8, 0.025, 0.04], [0, 2.95, z + 0.12]))
  const ceiling = new THREE.MeshStandardMaterial({ color: 0x0c0e12, roughness: 0.8 })
  group.add(box(ceiling, [8, 0.05, 2.6], [0, 3.12, z + 1.3]))
  // Reflections of the room on the glass: a faint cool gradient, strongest low down.
  const cv = document.createElement('canvas')
  cv.width = 4
  cv.height = 256
  const g = cv.getContext('2d')!
  const grad = g.createLinearGradient(0, 0, 0, 256)
  grad.addColorStop(0, 'rgba(120,140,170,0.02)')
  grad.addColorStop(1, 'rgba(150,170,200,0.16)')
  g.fillStyle = grad
  g.fillRect(0, 0, 4, 256)
  const reflTex = new THREE.CanvasTexture(cv)
  const glass = new THREE.MeshBasicMaterial({
    map: reflTex,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  })
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(8, 3), glass)
  pane.position.set(0, 1.5, z + 0.04)
  group.add(pane)
  return {
    group,
    fades: fadesOf(group),
    dispose: () => {
      reflTex.dispose()
      disposeGroup(group)
    }
  }
}

/** Space station: a white panelled bay with a big window; Earth turns below, stars beyond. */
function spaceRig(earth: THREE.Texture, clouds: THREE.Texture): Rig {
  const group = new THREE.Group()
  const panel = new THREE.MeshStandardMaterial({ color: 0xe6eaef, roughness: 0.55, metalness: 0.1 })
  const seam = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.6 })
  const glow = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 1.0, 2.2) })
  const z = -1.9
  // Window opening x -0.95…0.95, y 0.7…2.3; walls around it.
  group.add(box(panel, [6, 2, 0.2], [0, 3.3, z])) // above
  group.add(box(panel, [6, 1.4, 0.2], [0, 0, z])) // below
  group.add(box(panel, [2.2, 1.6, 0.2], [-2.05, 1.5, z])) // left
  group.add(box(panel, [2.2, 1.6, 0.2], [2.05, 1.5, z])) // right
  // Bevelled frame and seams between wall panels.
  for (const [w, h, x, y] of [
    [2.0, 0.08, 0, 2.3],
    [2.0, 0.08, 0, 0.7],
    [0.08, 1.68, -0.98, 1.5],
    [0.08, 1.68, 0.98, 1.5]
  ] as const)
    group.add(box(seam, [w, h, 0.26], [x, y, z + 0.02]))
  for (const x of [-1.9, 1.9]) group.add(box(seam, [0.02, 6, 0.21], [x, 1.5, z + 0.01]))
  // Signal-blue light strips along the sill and the top of the window.
  group.add(box(glow, [1.8, 0.015, 0.02], [0, 0.76, z + 0.16]))
  group.add(box(glow, [1.8, 0.015, 0.02], [0, 2.24, z + 0.16]))

  const planet = new THREE.Group()
  planet.position.set(1.4, -3.4, -10)
  planet.rotation.set(0.35, 0, 0.2)
  const ground = new THREE.Mesh(
    new THREE.SphereGeometry(4.2, 96, 64),
    new THREE.MeshStandardMaterial({ map: earth, roughness: 0.85, metalness: 0 })
  )
  const cloudMesh = new THREE.Mesh(
    new THREE.SphereGeometry(4.24, 96, 64),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      alphaMap: clouds,
      transparent: true,
      depthWrite: false,
      roughness: 1
    })
  )
  // Atmosphere: a blue rim brightest at the limb.
  const air = new THREE.Mesh(
    new THREE.SphereGeometry(4.45, 64, 48),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { opacity: { value: 1 } },
      vertexShader: /* glsl */ `
        varying float vRim;
        void main() {
          vec3 n = normalize(normalMatrix * normal);
          vec3 v = normalize(-(modelViewMatrix * vec4(position, 1.0)).xyz);
          vRim = pow(1.0 - abs(dot(n, v)), 3.0);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float opacity;
        varying float vRim;
        void main() { gl_FragColor = vec4(vec3(0.3, 0.6, 1.4) * vRim * opacity, 1.0); }`
    })
  )
  planet.add(ground, cloudMesh, air)
  const sun = new THREE.DirectionalLight(0xfff4e8, 1.6)
  sun.position.set(6, 3, 2)
  sun.target = planet
  group.add(planet, sun)
  return {
    group,
    fades: fadesOf(group),
    update: (dt) => {
      ground.rotation.y += dt * 0.006
      cloudMesh.rotation.y += dt * 0.0075
    },
    dispose: () => {
      earth.dispose()
      clouds.dispose()
      disposeGroup(group)
    }
  }
}

/**
 * The stage background: a sky sphere around the camera that shows a 360° photo or a flat
 * backdrop, plus an optional set piece (window, station) — and the change between two of them,
 * a scan line climbing the frame while the lights and reflections follow.
 */
export class Backdrop {
  readonly sky: THREE.Mesh
  private mat: THREE.ShaderMaterial
  private current: Loaded | null = null
  private next: Loaded | null = null
  private t = 0
  private time = 0
  /** Only the newest request is shown (a slow load must not land after a newer one) */
  private want: SceneId | null = null
  private loader = new THREE.TextureLoader()
  private size = new THREE.Vector2()
  private envSwapped = false
  /** Draws the 3D scans: made with the first one, then kept */
  private spark: Promise<SparkRenderer> | null = null
  private sparkNow: SparkRenderer | null = null
  /** A scan's environment map is being drawn: the stage must not render (it would flash) */
  holding = false
  /** Spark's aperture for the scans (a field so it can be tuned live from devtools) */
  splatAperture = SPLAT_APERTURE
  /** A scene is fully shown (after its transition) */
  onShown: ((id: SceneId) => void) | null = null
  /** The splat renderer, once it exists (the post-processing hides it from its depth passes) */
  onSpark: ((spark: SparkRenderer) => void) | null = null

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    /** The menu look's window-light canvas and its environment */
    private menuBg: THREE.Texture,
    private menuEnv: THREE.Texture,
    /** Neutral studio reflections, for the colour backdrops and the station */
    private studioEnv: THREE.Texture,
    /** Lights, grade and reflections for a given mix of scenes */
    private apply: (light: Lighting, env: THREE.Texture) => void
  ) {
    this.mat = new THREE.ShaderMaterial({
      ...SkyShader,
      uniforms: THREE.UniformsUtils.clone(SkyShader.uniforms),
      side: THREE.BackSide,
      depthWrite: false
    })
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 64, 32), this.mat)
    this.sky.renderOrder = -1
    this.sky.frustumCulled = false
    this.sky.visible = false
    scene.add(this.sky)
  }

  get shown(): SceneId | null {
    return (this.next ?? this.current)?.look.id ?? null
  }

  setVisible(on: boolean): void {
    this.sky.visible = on && !!this.current
    for (const l of [this.current, this.next]) if (l?.rig) l.rig.group.visible = on
  }

  private sparkRenderer(): Promise<SparkRenderer> {
    this.spark ??= sparkModule().then(({ SparkRenderer }) => {
      const spark = new SparkRenderer({ renderer: this.renderer })
      this.scene.add(spark)
      this.sparkNow = spark
      this.onSpark?.(spark)
      return spark
    })
    return this.spark
  }

  /** Hide everything in the scene except `keep` (and hold the stage) until the returned call. */
  private hideAllBut(keep: THREE.Object3D[]): () => void {
    const hidden = this.scene.children.filter((o) => o.visible && !keep.includes(o))
    for (const o of hidden) o.visible = false
    this.holding = true
    return () => {
      for (const o of hidden) o.visible = true
      this.holding = false
    }
  }

  private async load(look: SceneLook, meta: SplatMeta | null): Promise<Loaded> {
    const owned: { dispose(): void }[] = []
    const tex = async (file: string, repeat = false): Promise<THREE.Texture> => {
      const t = await this.loader.loadAsync(sceneUrl(look.id, file))
      t.colorSpace = THREE.SRGBColorSpace
      t.anisotropy = 4
      if (repeat) t.wrapS = THREE.RepeatWrapping
      owned.push(t)
      return t
    }
    switch (look.kind) {
      case 'screen':
        if (!look.colors) return { look, tex: this.menuBg, mode: 1, env: this.menuEnv, owned }
        {
          const t = colorBackdrop(look.colors)
          owned.push(t)
          return { look, tex: t, mode: 1, env: this.studioEnv, owned }
        }
      case 'splat': {
        if (!meta) throw new Error('scene.json is missing')
        const spark = await this.sparkRenderer()
        const s = await loadSplat(look.id as SplatSceneId, meta, spark, this.scene, {
          hideAllBut: (keep) => this.hideAllBut(keep)
        })
        const edge = new THREE.Color(s.placement.backdrop)
        const glow = '#' + edge.clone().lerp(new THREE.Color(0xffffff), 0.12).getHexString()
        const backdrop = colorBackdrop([glow, s.placement.backdrop])
        owned.push(backdrop, s.env)
        const group = new THREE.Group()
        group.add(s.mesh)
        return {
          look,
          tex: backdrop,
          mode: 1,
          env: s.env,
          owned,
          splat: { mesh: s.mesh, placement: s.placement },
          rig: {
            group,
            fades: [],
            fade: (k) => (s.mesh.opacity = k),
            dispose: () => {
              s.mesh.dispose()
              group.removeFromParent()
            }
          }
        }
      }
      case 'space': {
        const [earth, clouds] = await Promise.all([
          this.loader.loadAsync(sceneUrl(look.id, 'earth.jpg')),
          this.loader.loadAsync(sceneUrl(look.id, 'clouds.jpg'))
        ])
        earth.colorSpace = THREE.SRGBColorSpace
        earth.anisotropy = 4
        const stars = starfield()
        owned.push(stars)
        return {
          look,
          tex: stars,
          mode: 0,
          env: this.studioEnv,
          owned,
          rig: spaceRig(earth, clouds)
        }
      }
      default: {
        const [photo, hdr] = await Promise.all([
          tex('bg.jpg', true),
          new HDRLoader().loadAsync(sceneUrl(look.id, 'env.hdr'))
        ])
        const blurred = preblur(this.renderer, photo, look.blur)
        owned.push(blurred)
        const bg = blurred.texture
        const pmrem = new THREE.PMREMGenerator(this.renderer)
        hdr.mapping = THREE.EquirectangularReflectionMapping
        const env = pmrem.fromEquirectangular(hdr).texture
        pmrem.dispose()
        hdr.dispose()
        owned.push(env)
        return {
          look,
          tex: bg,
          mode: 0,
          env,
          owned,
          ...(look.kind === 'window' ? { rig: windowRig() } : {})
        }
      }
    }
  }

  private release(l: Loaded): void {
    for (const t of l.owned) t.dispose()
    l.rig?.dispose()
  }

  private bind(slot: 'A' | 'B', l: Loaded): void {
    const u = this.mat.uniforms
    u[`map${slot}`].value = l.tex
    u[`mode${slot}`].value = l.mode
    u[`view${slot}`].value.set(l.look.center ?? 0.5, l.look.pitch ?? 0)
    u[`blur${slot}`].value = l.look.blur
    u[`gain${slot}`].value = l.look.gain
  }

  private setRigOpacity(l: Loaded | null, k: number): void {
    l?.rig?.fade?.(k)
    for (const [m, o] of l?.rig?.fades ?? []) {
      m.opacity = o * k
      // Shader materials (the atmosphere) take it as a uniform.
      const u = (m as THREE.ShaderMaterial).uniforms?.opacity
      if (u) u.value = m.opacity
    }
  }

  /**
   * Change to a scene: at once the first time, then with the scan-line transition. `again`
   * reloads the scene shown (a 3D scan whose placement changed).
   */
  async show(id: SceneId, again = false): Promise<void> {
    if (id === this.shown && this.want === null && !again) return
    this.want = id
    let loaded: Loaded
    try {
      const meta = isSplatScene(id) ? await window.api.scenesMeta(id) : null
      if (isSplatScene(id) && !meta) throw new Error('no such scan')
      if (this.want !== id) return
      loaded = await this.load(this.withView(lookFor(id, !!meta?.dark)), meta)
    } catch (err) {
      console.error(`[scene] ${id} could not be loaded:`, err)
      if (this.want === id) this.want = null
      if (!this.current && id !== 'window-light') await this.show('window-light')
      return
    }
    if (this.want !== id) {
      this.release(loaded)
      return
    }
    this.want = null
    // A change already under way ends now; the new one starts from it.
    if (this.next) this.finish()
    if (loaded.rig) this.scene.add(loaded.rig.group)
    if (!this.current) {
      this.current = loaded
      this.bind('A', loaded)
      this.setRigOpacity(loaded, 1)
      this.sky.visible = true
      this.apply(loaded.look.light, loaded.env)
      this.onShown?.(id)
      return
    }
    this.next = loaded
    this.bind('B', loaded)
    this.setRigOpacity(loaded, 0)
    this.t = 0
    this.envSwapped = false
  }

  /** 360° photos turned by the user (Settings ui.sceneViews) */
  private views: SceneView[] = []

  private withView(look: SceneLook): SceneLook {
    const v = this.views.find((x) => x.id === look.id)
    return v ? { ...look, center: v.center ?? look.center, pitch: v.pitch ?? look.pitch } : look
  }

  /** New saved photo angles: the photo shown follows at once (Save, Reset). */
  setViews(views: SceneView[]): void {
    this.views = views
    const l = this.current
    if (!l || this.next || (l.look.kind !== 'pano' && l.look.kind !== 'window')) return
    const base = lookFor(l.look.id)
    const look = this.withView({ ...l.look, center: base.center, pitch: base.pitch })
    this.setView(look.center ?? 0.5, look.pitch ?? 0)
  }

  /** What the Adjust panel can change in the scene shown (null: a colour, the window light, space) */
  adjustable(): Adjustable | null {
    const l = this.current
    // Only a scene that has finished coming in.
    if (!l || this.next || this.want) return null
    const id = l.look.id
    if (l.splat) return { id, kind: 'splat', placement: { ...l.splat.placement } }
    if (l.look.kind === 'pano' || l.look.kind === 'window')
      return { id, kind: 'photo', center: l.look.center ?? 0.5, pitch: l.look.pitch ?? 0 }
    return null
  }

  /** Move the scan shown (live; scene.json is written by the caller). */
  setPlacement(p: Placement): void {
    const l = this.current
    if (!l?.splat || this.next) return
    l.splat.placement = { ...p }
    applyPlacement(l.splat.mesh, p)
  }

  /** Turn / tilt the photo shown (live). */
  setView(center: number, pitch: number): void {
    const l = this.current
    if (!l || this.next) return
    l.look = { ...l.look, center, pitch }
    this.bind('A', l)
  }

  /** Light her again from where the scan now stands (after the Adjust panel moved it). */
  async refreshEnv(): Promise<void> {
    const l = this.current
    const spark = this.sparkNow
    if (!l?.splat || !spark) return
    const env = await scanEnv(l.splat.mesh, spark, this.scene, {
      hideAllBut: (keep) => this.hideAllBut(keep)
    })
    if (this.current !== l) return env.dispose()
    const old = l.env
    l.env = env
    l.owned = l.owned.filter((t) => t !== old)
    l.owned.push(env)
    old.dispose()
    this.apply(l.look.light, env)
  }

  /** Apply the shown scene's lights again (the look was off and is back). */
  reapply(): void {
    const l = this.next ?? this.current
    if (l) this.apply(l.look.light, l.env)
  }

  private finish(): void {
    const old = this.current!
    this.current = this.next!
    this.next = null
    this.bind('A', this.current)
    this.mat.uniforms.progress.value = 0
    this.setRigOpacity(this.current, 1)
    this.apply(this.current.look.light, this.current.env)
    this.release(old)
    this.onShown?.(this.current.look.id)
  }

  /** Every frame: follow the camera, run a transition, turn the planet. */
  update(dt: number, camera: THREE.Camera): void {
    this.time += dt
    this.sky.position.copy(camera.position)
    if (this.sparkNow) {
      this.sparkNow.focalDistance = camera.position.distanceTo(HEAD)
      this.sparkNow.apertureAngle = this.splatAperture
    }
    const u = this.mat.uniforms
    u.time.value = this.time
    this.renderer.getDrawingBufferSize(this.size)
    u.resolution.value.copy(this.size)
    this.current?.rig?.update?.(dt)
    if (!this.next || !this.current) return
    this.next.rig?.update?.(dt)
    this.t = Math.min(1, this.t + dt / TRANSITION_S)
    const p = this.t * this.t * (3 - 2 * this.t)
    u.progress.value = Math.max(0.0001, p)
    this.setRigOpacity(this.current, 1 - p)
    this.setRigOpacity(this.next, p)
    if (!this.envSwapped && p >= 0.5) this.envSwapped = true
    const env = this.envSwapped ? this.next.env : this.current.env
    this.apply(mixLight(this.current.look.light, this.next.look.light, p), env)
    if (this.t >= 1) this.finish()
  }

  dispose(): void {
    for (const l of [this.current, this.next]) if (l) this.release(l)
    this.sparkNow?.removeFromParent()
    this.sparkNow?.dispose()
    this.sky.geometry.dispose()
    this.mat.dispose()
    this.sky.removeFromParent()
  }
}
