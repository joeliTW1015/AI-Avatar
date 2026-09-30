import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm'
import {
  VRMAnimationLoaderPlugin,
  createVRMAnimationClip,
  type VRMAnimation
} from '@pixiv/three-vrm-animation'
import type { AvatarMotion, CharacterInfo, Emotion } from '../../../shared/types'
import { ExpressionController } from './expressions'
import { LipSync } from './lipSync'

export type Gaze = 'user' | 'panel'

const LED_LEVELS = { idle: 3, pulseMin: 1, pulseMax: 6 }

/** Offset of the status LED from the head bone, in world space at rest pose (character's right temple). */
const LED_OFFSET = new THREE.Vector3(-0.068, 0.07, 0.035)
/** Direction the LED disc faces: outward from the temple, turned partly toward the camera. */
const LED_NORMAL = new THREE.Vector3(-0.75, 0.05, 0.65).normalize()

/**
 * Owns the three.js scene: VRM model, idle/one-shot animations, expressions, lip sync,
 * gaze and the temple LED.
 */
export class Viewer {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(22, 1, 0.1, 20)
  private timer = new THREE.Timer()
  private vrm: VRM | null = null
  private mixer: THREE.AnimationMixer | null = null
  private idle: THREE.AnimationAction | null = null
  private clips = new Map<string, THREE.AnimationClip>()
  private expr: ExpressionController | null = null
  private lip = new LipSync()
  private fakeTalkUntil = 0
  private lookTarget = new THREE.Object3D()
  private gaze: Gaze = 'user'
  private pointer = new THREE.Vector2()
  private led: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial> | null = null
  /** The model's own LED (DBH androids have one on the temple), driven through its emissive colour. */
  private modelLed: THREE.MeshStandardMaterial | null = null
  private ledPulse = false
  private controls: OrbitControls
  /** Debug overrides applied after the expression controller each frame. */
  private exprOverrides = new Map<string, number>()
  private raf = 0
  private resizeObs: ResizeObserver
  private head = new THREE.Vector3(0, 1.4, 0)

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
    this.renderer.setPixelRatio(window.devicePixelRatio)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    // Soft studio reflections so PBR models (real skin, fabric) don't look flat.
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    this.scene.environmentIntensity = 0.7
    pmrem.dispose()

    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 0.45
    this.controls.maxDistance = 4
    this.controls.maxPolarAngle = Math.PI * 0.62
    this.controls.zoomSpeed = 0.8
    canvas.addEventListener('dblclick', this.frame)

    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(0.6, 1.6, 1.4)
    const fill = new THREE.DirectionalLight(0xdfe9f5, 0.9)
    fill.position.set(-1.2, 1.0, 0.8)
    this.scene.add(key, fill, new THREE.AmbientLight(0xffffff, 0.55), this.lookTarget)

    this.resizeObs = new ResizeObserver(() => this.resize())
    this.resizeObs.observe(canvas.parentElement!)
    window.addEventListener('pointermove', this.onPointer)
    this.resize()
    this.loop()
  }

  dispose(): void {
    cancelAnimationFrame(this.raf)
    this.resizeObs.disconnect()
    window.removeEventListener('pointermove', this.onPointer)
    this.canvas.removeEventListener('dblclick', this.frame)
    this.controls.dispose()
    this.lip.stop()
    if (this.vrm) VRMUtils.deepDispose(this.vrm.scene)
    this.renderer.dispose()
  }

  async load(info: CharacterInfo, onProgress?: (p: number) => void): Promise<void> {
    const loader = new GLTFLoader()
    loader.register((parser) => new VRMLoaderPlugin(parser))
    loader.register((parser) => new VRMAnimationLoaderPlugin(parser))

    const gltf = await loader.loadAsync(
      info.modelUrl,
      (e) => e.total && onProgress?.(e.loaded / e.total)
    )
    const vrm = gltf.userData.vrm as VRM
    VRMUtils.removeUnnecessaryVertices(gltf.scene)
    // No VRMUtils.combineSkeletons(): it corrupts skinning on large rigs (448-bone Chloe rip).
    VRMUtils.rotateVRM0(vrm)
    vrm.scene.traverse((o) => (o.frustumCulled = false))
    this.scene.add(vrm.scene)
    this.vrm = vrm
    this.mixer = new THREE.AnimationMixer(vrm.scene)
    this.mixer.addEventListener('finished', this.onMotionFinished)
    if (vrm.expressionManager) this.expr = new ExpressionController(vrm.expressionManager)
    if (vrm.lookAt) vrm.lookAt.target = this.lookTarget

    vrm.scene.updateMatrixWorld(true)
    const head = vrm.humanoid.getRawBoneNode('head')
    if (head) {
      const p = head.getWorldPosition(new THREE.Vector3())
      this.head.copy(p)
      const led = this.findModelLed(vrm.scene)
      if (led) this.modelLed = led
      else this.attachLed(head, p)
    }
    this.frame()

    await Promise.all(
      Object.entries(info.animations).map(async ([name, url]) => {
        try {
          const g = await loader.loadAsync(url)
          const anim = (g.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0]
          if (!anim) return
          const clip = createVRMAnimationClip(anim, vrm)
          // Keep the character planted: drop root translation (some clips walk toward the camera).
          clip.tracks = clip.tracks.filter((t) => !t.name.endsWith('.position'))
          this.clips.set(name, clip)
        } catch (err) {
          console.warn(`animation ${name} failed to load`, err)
        }
      })
    )
    const idleClip = this.clips.get('idle')
    if (idleClip) {
      this.idle = this.mixer.clipAction(idleClip)
      this.idle.play()
    }
  }

  setEmotion(e: Emotion): void {
    this.expr?.setEmotion(e)
  }

  setVolume(v: number): void {
    this.lip.setVolume(v)
  }

  setGaze(g: Gaze): void {
    this.gaze = g
  }

  setLed(color: string, pulse: boolean): void {
    this.led?.material.color.set(color)
    if (this.modelLed) {
      this.modelLed.emissive.set(color)
      this.modelLed.color.set(color)
    }
    this.ledPulse = pulse
  }

  /** Debug/testing: hold an expression at a weight (null clears). */
  setExpressionOverride(name: string, weight: number | null): void {
    if (weight === null) this.exprOverrides.delete(name)
    else this.exprOverrides.set(name, weight)
  }

  playMotion(m: AvatarMotion): void {
    const clip = m !== 'none' ? this.clips.get(m) : undefined
    if (!clip || !this.mixer) return
    const action = this.mixer.clipAction(clip)
    action.reset()
    action.setLoop(THREE.LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    if (this.idle) action.crossFadeFrom(this.idle, 0.4, false)
  }

  /** Speak with real audio, or mime the words for roughly their reading time when there is none. */
  async speak(audio: ArrayBuffer | null, text: string): Promise<void> {
    this.stopSpeaking()
    if (audio) {
      try {
        await this.lip.play(audio)
        return
      } catch (err) {
        console.warn('audio playback failed', err)
      }
    }
    const ms = Math.max(1200, [...text].length * 170)
    this.fakeTalkUntil = performance.now() + ms
    await new Promise((r) => setTimeout(r, ms))
  }

  stopSpeaking(): void {
    this.lip.stop()
    this.fakeTalkUntil = 0
  }

  private onMotionFinished = (e: { action: THREE.AnimationAction }): void => {
    if (!this.idle || e.action === this.idle) return
    this.idle.reset().play()
    this.idle.crossFadeFrom(e.action, 0.5, false)
  }

  private onPointer = (e: PointerEvent): void => {
    this.pointer.set(
      (e.clientX / window.innerWidth) * 2 - 1,
      -(e.clientY / window.innerHeight) * 2 + 1
    )
  }

  /** Find a mesh named "led" and give it its own emissive material we can recolour. */
  private findModelLed(root: THREE.Object3D): THREE.MeshStandardMaterial | null {
    let found: THREE.MeshStandardMaterial | null = null
    root.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (found || !mesh.isMesh || !/led/i.test(mesh.name)) return
      const mat = new THREE.MeshStandardMaterial({
        color: '#2f8fd8',
        emissive: '#2f8fd8',
        emissiveIntensity: LED_LEVELS.idle,
        roughness: 0.2,
        toneMapped: false
      })
      mesh.material = mat
      found = mat
    })
    return found
  }

  private attachLed(head: THREE.Object3D, headPos: THREE.Vector3): void {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(0.0075, 0.0115, 40),
      // Drawn over everything: VRoid hair usually covers the temple.
      new THREE.MeshBasicMaterial({
        color: '#2f8fd8',
        transparent: true,
        side: THREE.DoubleSide,
        toneMapped: false,
        depthTest: false
      })
    )
    mesh.renderOrder = 1000
    const pos = headPos.clone().add(LED_OFFSET)
    mesh.position.copy(pos)
    mesh.lookAt(pos.clone().add(LED_NORMAL))
    this.scene.add(mesh)
    head.attach(mesh)
    this.led = mesh
  }

  /**
   * Frame head to waist. Distance is chosen so a FRAME_H × FRAME_W window around the upper body
   * fits whatever the stage aspect is (tall tiled windows included).
   */
  private frame = (): void => {
    const FRAME_H = 1.0
    const FRAME_W = 0.66
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))
    const dist = Math.max(FRAME_H / 2 / t, FRAME_W / 2 / (t * this.camera.aspect))
    const { x, y, z } = this.head
    // Aim a little below the head so the HUD rows above and below stay clear of the face.
    this.camera.position.set(x, y - 0.1, z + dist)
    this.controls.target.set(x, y - 0.24, z)
    this.controls.update()
  }

  private resize(): void {
    const el = this.canvas.parentElement!
    const w = el.clientWidth
    const h = el.clientHeight
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / Math.max(1, h)
    this.camera.updateProjectionMatrix()
    // Keep the user's orbit; only frame automatically until a model is loaded.
    if (!this.vrm) this.frame()
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop)
    this.timer.update()
    const dt = Math.min(this.timer.getDelta(), 0.1)
    const now = performance.now()

    // Gaze: follow the pointer, or glance toward the log panel while Claude works.
    const cam = this.camera.position
    if (this.gaze === 'panel') {
      this.lookTarget.position.lerp(new THREE.Vector3(cam.x + 0.9, cam.y - 0.35, cam.z), dt * 3)
    } else {
      this.lookTarget.position.lerp(
        new THREE.Vector3(cam.x + this.pointer.x * 0.5, cam.y + this.pointer.y * 0.3, cam.z),
        dt * 5
      )
    }

    let mouth = this.lip.volume()
    if (now < this.fakeTalkUntil)
      mouth = Math.max(0, Math.sin(now / 55) * 0.5 + Math.sin(now / 23) * 0.3 + 0.2)
    this.expr?.setMouth(mouth)
    this.expr?.update(dt)
    for (const [name, w] of this.exprOverrides) this.vrm?.expressionManager?.setValue(name, w)

    const wave = 0.5 + 0.5 * Math.sin(now / 160)
    if (this.led) this.led.material.opacity = this.ledPulse ? 0.55 + 0.45 * wave : 1
    if (this.modelLed)
      this.modelLed.emissiveIntensity = this.ledPulse
        ? LED_LEVELS.pulseMin + (LED_LEVELS.pulseMax - LED_LEVELS.pulseMin) * wave
        : LED_LEVELS.idle
    this.controls.update()

    this.mixer?.update(dt)
    this.vrm?.update(dt)
    this.renderer.render(this.scene, this.camera)
  }
}
