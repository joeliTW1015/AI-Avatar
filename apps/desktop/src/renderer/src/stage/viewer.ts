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
import type { AvatarMotion, CharacterInfo, Emotion, SpeechTrack } from '../../../shared/types'
import { ExpressionController } from './expressions'
import { Gestures } from './gestures'
import { LedAnimator, ringFrame, type LedMode } from './led'
import { setVoiceLevel } from './voiceLevel'
import { FaceRig } from './faceRig'
import { LipSync, VISEMES, type MouthFrame } from './lipSync'
import { MENU, MenuLook } from './menuLook'
import { Backdrop, type Adjustable } from './backdrop'
import type { SceneId, SceneView } from '../../../shared/scenes'
import type { Placement } from './splat'

/** Mouse input on the stage while the Adjust panel is open (pixels; fine = Shift held) */
export interface AdjustInput {
  drag(dx: number, dy: number, button: number, fine: boolean): void
  wheel(dy: number, fine: boolean): void
}
import { refineMaterials } from './materials'
import { speechStreams } from './speechStreams'
import { SpeechMotion } from './speechMotion'

export type Gaze = 'user' | 'panel'
export type StageLook = 'menu' | 'studio'

/** Pet-mode framing: height and width (metres) of the view around the head */
const PET_FRAME = { h: 0.62, w: 0.46, drop: 0.07 }

/** Emissive strength of the model's LED; the circling arc and flashing come from LedAnimator. */
const LED_INTENSITY = 4
/** Cursor following: max head turn, share of the gaze the head takes, idle time before looking back. */
const HEAD_FOLLOW_MAX = THREE.MathUtils.degToRad(15)
const HEAD_FOLLOW_SHARE = 0.5
/** Head-turn spring frequency (Hz): lower is lazier */
const HEAD_SPRING_HZ = 2.2
/** Any look-away (mood, speech, gesture) longer than this is pulled back to the user */
const GAZE_RESET_S = 6
const CURSOR_IDLE_MS = 3000
/** Cursor glances: she looks at a moving pointer only now and then, briefly. */
const GLANCE_MS = [1200, 2000]
const GLANCE_GAP_MS = [15_000, 35_000]
const GLANCE_CHANCE = 0.5
/** Chance of a blink when the gaze jumps to a new target. */
const GAZE_BLINK_CHANCE = 0.6
/** How much of the idle animation's head drift is turned back toward the camera. */
const EYE_CONTACT_SHARE = 0.8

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
  private modelVisible = true
  /** 3D stage on; off: nothing is rendered and the camera is locked (voice level goes to onVoice) */
  private active = true
  private voice = 0
  /** Her voice level 0–1 each frame while the stage is off (drives the blue ring) */
  onVoice: ((level: number) => void) | null = null
  /** A scene is fully shown behind her (after its transition) */
  onSceneShown: ((id: SceneId) => void) | null = null
  /** A thumbnail wanted from the next frame (without her) */
  private thumbWant: ((jpeg: Blob | null) => void) | null = null
  private scene = new THREE.Scene()
  /** Far plane 400 m: 3D scans of whole places (a castle seen from its meadow) must not be cut off */
  private camera = new THREE.PerspectiveCamera(22, 1, 0.1, 400)
  private timer = new THREE.Timer()
  private vrm: VRM | null = null
  private mixer: THREE.AnimationMixer | null = null
  private idle: THREE.AnimationAction | null = null
  private clips = new Map<string, THREE.AnimationClip>()
  private expr: ExpressionController | null = null
  /** The character's mouth size (character.json `mouth`) */
  private mouthGain = 1
  private lip = new LipSync()
  private fakeTalkUntil = 0
  private lookTarget = new THREE.Object3D()
  private gaze: Gaze = 'user'
  private pointer = new THREE.Vector2()
  private pointerAt = 0
  /** A cursor glance lasts until this time; the next one may start after nextGlanceAt. */
  private glanceUntil = 0
  private nextGlanceAt = 0
  private followCursor = true
  private lipMode: 'phonemes' | 'visemes' | 'volume' = 'phonemes'
  private faceRig: FaceRig | null = null
  /** This frame's mouth (shapes go to the expressions, the jaw to FaceRig) */
  private mouth: MouthFrame | null = null
  private busy = false
  private speechMotion = new SpeechMotion()
  private gestures: Gestures | null = null
  /** Small random eye movements while looking at the user. */
  private saccade = new THREE.Vector2()
  private saccadeTimer = 0
  private emotion: Emotion = 'neutral'
  /** Where the gaze drifts away from the user (pensive/uneasy), and for how long. */
  private away = new THREE.Vector2()
  private awayTimer = 0
  /** Which way the next mood glance goes (rotates so it isn't always the same corner) */
  private awaySide = 0
  /** How long the gaze has been off the user (safety: pull it back after GAZE_RESET_S) */
  private offFor = 0
  /** Head-look spring velocities (yaw, pitch) */
  private lookVel = { yaw: 0, pitch: 0 }
  private led: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial> | null = null
  /** The model's own LED (DBH androids have one on the temple), driven through its emissive colour. */
  private modelLed: THREE.MeshStandardMaterial | null = null
  private ledAnim: LedAnimator | null = null
  private controls: OrbitControls
  /** Debug overrides applied after the expression controller each frame. */
  private exprOverrides = new Map<string, number>()
  private raf = 0
  private resizeObs: ResizeObserver
  private head = new THREE.Vector3(0, 1.4, 0)
  private look: StageLook = 'studio'
  /** Idle pose at t=0, used to damp the idle animation's sway in the menu look. */
  private stillPose: [THREE.Object3D, THREE.Quaternion][] = []
  /**
   * The animation's own pose from the last mixer update. three.js only writes a track when its
   * value changes, so any offset we add on top (damping, head turns, gestures) must be undone
   * before the next update, or it sticks (and accumulates) while a track holds still.
   */
  private basePose: [THREE.Object3D, THREE.Quaternion][] = []
  private oneShot = false
  private menu: MenuLook
  private studioLights = new THREE.Group()
  private studioEnv: THREE.Texture
  /** Scene backgrounds (not in the pet, which stays see-through) */
  private backdrop: Backdrop | null = null
  private sceneId: SceneId = 'window-light'

  constructor(
    private canvas: HTMLCanvasElement,
    /** Pet mode: fixed close-up on a transparent background, no camera controls */
    private pet = false
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
    this.renderer.setPixelRatio(window.devicePixelRatio)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    // Soft studio reflections so PBR models (real skin, fabric) don't look flat.
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    this.studioEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    this.scene.environment = this.studioEnv
    this.scene.environmentIntensity = 0.7
    pmrem.dispose()
    this.menu = new MenuLook(this.renderer, this.scene, this.camera)
    if (!pet)
      this.backdrop = new Backdrop(
        this.renderer,
        this.scene,
        this.menu.background,
        this.menu.environment,
        this.studioEnv,
        (light, env) => {
          if (this.look !== 'menu') return
          this.menu.applyLighting(light)
          this.scene.environment = env
          this.scene.environmentIntensity = light.env
          this.renderer.toneMappingExposure = light.exposure
        }
      )
    if (this.backdrop) {
      this.backdrop.onShown = (id) => this.onSceneShown?.(id)
      // Splats write no depth; GTAO and the lens blur must not draw them as flat quads.
      this.backdrop.onSpark = (spark) => this.menu.hideFromDepth(spark)
    }

    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 0.45
    this.controls.maxDistance = 4
    this.controls.maxPolarAngle = Math.PI * 0.62
    this.controls.zoomSpeed = 0.8
    // Once the user turns or zooms the camera, resizes keep their view instead of reframing.
    this.controls.addEventListener('start', () => (this.userCamera = true))
    // The pet window is dragged by its body, so the camera must not turn with the mouse.
    this.controls.enabled = !pet
    if (!pet) canvas.addEventListener('dblclick', this.reframe)

    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(0.6, 1.6, 1.4)
    const fill = new THREE.DirectionalLight(0xdfe9f5, 0.9)
    fill.position.set(-1.2, 1.0, 0.8)
    this.studioLights.add(key, fill, new THREE.AmbientLight(0xffffff, 0.55))
    this.scene.add(this.studioLights, this.lookTarget)

    this.resizeObs = new ResizeObserver(() => this.resize())
    this.resizeObs.observe(canvas.parentElement!)
    // The canvas itself shrinks into a corner box on study pages.
    this.resizeObs.observe(canvas)
    window.addEventListener('pointermove', this.onPointer)
    this.resize()
    this.loop()
  }

  dispose(): void {
    cancelAnimationFrame(this.raf)
    this.resizeObs.disconnect()
    window.removeEventListener('pointermove', this.onPointer)
    this.canvas.removeEventListener('dblclick', this.reframe)
    this.endAdjust()
    this.controls.dispose()
    this.backdrop?.dispose()
    this.menu.dispose()
    this.studioEnv.dispose()
    this.lip.stop()
    if (this.vrm) VRMUtils.deepDispose(this.vrm.scene)
    this.renderer.dispose()
    // Give the GPU memory back now rather than whenever the context is collected.
    this.renderer.forceContextLoss()
    void this.lip.audio.close().catch(() => undefined)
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
    vrm.scene.traverse((o) => {
      o.frustumCulled = false
      // Cut-out hair and lashes: alpha-to-coverage turns the hard edge into MSAA-smoothed strands.
      const mesh = o as THREE.Mesh
      for (const m of mesh.isMesh ? [mesh.material].flat() : [])
        if (m.alphaTest > 0) m.alphaToCoverage = true
    })
    this.scene.add(vrm.scene)
    vrm.scene.visible = this.modelVisible
    this.vrm = vrm
    this.mixer = new THREE.AnimationMixer(vrm.scene)
    this.mixer.addEventListener('finished', this.onMotionFinished)
    if (vrm.expressionManager) this.expr = new ExpressionController(vrm.expressionManager)
    if (this.expr) this.expr.mouthGain = info.mouth
    this.mouthGain = info.mouth
    if (vrm.lookAt) vrm.lookAt.target = this.lookTarget
    this.basePose = Object.values(vrm.humanoid.normalizedHumanBones).map((b) => [
      b.node,
      b.node.quaternion.clone()
    ])
    this.gestures = new Gestures(vrm)
    this.faceRig = new FaceRig(vrm)

    vrm.scene.updateMatrixWorld(true)
    const head = vrm.humanoid.getRawBoneNode('head')
    if (head) {
      const p = head.getWorldPosition(new THREE.Vector3())
      this.head.copy(p)
      const led = this.findModelLed(vrm.scene)
      if (led) this.modelLed = led
      else this.attachLed(head, p)
    }
    // Realistic skin and hair; everything casts and receives the key light's soft shadow.
    refineMaterials(vrm.scene)
    vrm.scene.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      mesh.castShadow = !/led|_edge$/i.test(mesh.name)
      mesh.receiveShadow = true
    })
    this.menu.setFocus(this.head)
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
      this.mixer.update(0)
      this.stillPose = []
      for (const node of Object.values(vrm.humanoid.normalizedHumanBones))
        this.stillPose.push([node.node, node.node.quaternion.clone()])
    }
  }

  setEmotion(e: Emotion): void {
    this.emotion = e
    this.expr?.setEmotion(e)
  }

  setVolume(v: number): void {
    this.lip.setVolume(v)
  }

  setMuted(muted: boolean): void {
    this.lip.setMuted(muted)
  }

  setGaze(g: Gaze): void {
    this.gaze = g
  }

  /** "menu": the game's bright main-menu shot (portrait framing, scene, bloom); "studio": plain (pet). */
  setLook(look: StageLook): void {
    if (look === this.look) return
    this.look = look
    const menu = look === 'menu'
    this.menu.setEnabled(menu)
    this.studioLights.visible = !menu
    this.scene.background = null
    this.backdrop?.setVisible(menu)
    this.scene.environment = this.studioEnv
    this.scene.environmentIntensity = 0.7
    this.renderer.toneMapping = menu ? THREE.NeutralToneMapping : THREE.NoToneMapping
    this.renderer.toneMappingExposure = 1
    if (menu) {
      // The scene's own lights come back with it.
      if (this.backdrop) void this.backdrop.show(this.sceneId).then(() => this.backdrop?.reapply())
      else this.scene.background = this.menu.background
    }
    this.frame()
  }

  /**
   * The background behind her (a 3D place, a scan or a colour), changed with a scan-line
   * transition; `again` reloads the one shown.
   */
  setScene(id: SceneId, again = false): void {
    this.sceneId = id
    if (this.look === 'menu') void this.backdrop?.show(id, again)
  }

  /** 360° photo angles chosen by the user (Settings ui.sceneViews) */
  setSceneViews(views: SceneView[]): void {
    this.backdrop?.setViews(views)
  }

  /** What the Adjust panel can change in the scene shown */
  adjustable(): Adjustable | null {
    return this.look === 'menu' ? (this.backdrop?.adjustable() ?? null) : null
  }

  setPlacement(p: Placement): void {
    this.backdrop?.setPlacement(p)
  }

  setView(center: number, pitch: number): void {
    this.backdrop?.setView(center, pitch)
  }

  refreshSceneLight(): Promise<void> {
    return this.backdrop?.refreshEnv() ?? Promise.resolve()
  }

  private adjust: { input: AdjustInput; x: number; y: number; button: number } | null = null

  /**
   * Adjust mode: the camera goes back to the standard framing and stays put; drags and the wheel
   * on the stage go to `input` instead of turning or zooming the camera.
   */
  beginAdjust(input: AdjustInput): void {
    this.endAdjust()
    this.adjust = { input, x: 0, y: 0, button: -1 }
    this.controls.enabled = false
    this.reframe()
    this.canvas.addEventListener('pointerdown', this.adjustDown)
    this.canvas.addEventListener('wheel', this.adjustWheel, { passive: false })
    this.canvas.addEventListener('contextmenu', this.noMenu)
    window.addEventListener('pointermove', this.adjustMove)
    window.addEventListener('pointerup', this.adjustUp)
  }

  endAdjust(): void {
    if (!this.adjust) return
    this.adjust = null
    this.controls.enabled = this.active && !this.pet
    this.canvas.removeEventListener('pointerdown', this.adjustDown)
    this.canvas.removeEventListener('wheel', this.adjustWheel)
    this.canvas.removeEventListener('contextmenu', this.noMenu)
    window.removeEventListener('pointermove', this.adjustMove)
    window.removeEventListener('pointerup', this.adjustUp)
  }

  private adjustDown = (e: PointerEvent): void => {
    if (!this.adjust) return
    Object.assign(this.adjust, { x: e.clientX, y: e.clientY, button: e.button })
    e.preventDefault()
  }

  private adjustMove = (e: PointerEvent): void => {
    const a = this.adjust
    if (!a || a.button < 0) return
    a.input.drag(e.clientX - a.x, e.clientY - a.y, a.button, e.shiftKey)
    a.x = e.clientX
    a.y = e.clientY
  }

  private adjustUp = (): void => {
    if (this.adjust) this.adjust.button = -1
  }

  private adjustWheel = (e: WheelEvent): void => {
    e.preventDefault()
    this.adjust?.input.wheel(e.deltaY, e.shiftKey)
  }

  private noMenu = (e: Event): void => e.preventDefault()

  /** A 16:9 JPEG of the stage without her, from the next frame (scene thumbnails). */
  captureThumb(): Promise<Blob | null> {
    return new Promise((resolve) => {
      this.thumbWant?.(null)
      this.thumbWant = resolve
    })
  }

  private takeThumb(): void {
    const done = this.thumbWant!
    this.thumbWant = null
    const src = this.canvas
    const cv = document.createElement('canvas')
    cv.width = 512
    cv.height = 288
    // Centre crop to 16:9; the drawing buffer is still valid right after rendering.
    const k = Math.min(src.width / cv.width, src.height / cv.height)
    const w = cv.width * k
    const h = cv.height * k
    cv.getContext('2d')!.drawImage(
      src,
      (src.width - w) / 2,
      (src.height - h) / 2,
      w,
      h,
      0,
      0,
      cv.width,
      cv.height
    )
    cv.toBlob(done, 'image/jpeg', 0.85)
  }

  setBusy(b: boolean): void {
    this.busy = b
  }

  /** Hide or show the model (and its LED); voice, backdrop and everything else keep running. */
  setModelVisible(on: boolean): void {
    this.modelVisible = on
    if (this.vrm) this.vrm.scene.visible = on
  }

  /** Turn the 3D stage on or off: off stops rendering and disables mouse zoom and rotation. */
  setActive(on: boolean): void {
    this.active = on
    this.controls.enabled = on && !this.pet && !this.adjust
    if (on) {
      this.timer.update()
      this.voice = 0
      this.onVoice?.(0)
    }
  }

  /** Phone / radio colour on her voice */
  setRadio(on: boolean): void {
    this.lip.setRadio(on)
  }

  setFollowCursor(on: boolean): void {
    this.followCursor = on
  }

  setLipSync(mode: 'phonemes' | 'visemes' | 'volume'): void {
    this.lipMode = mode
    this.lip.usePhonemes = mode === 'phonemes'
  }

  private ledState: [string, LedMode] = ['#2f8fd8', 'idle']
  private flickerTimer: ReturnType<typeof setTimeout> | undefined

  /** A brief amber flicker of the LED (high software instability), then back to its status. */
  flickerLed(ms = 650): void {
    if (this.flickerTimer) return
    this.applyLed('#e0a01c', 'alert')
    this.flickerTimer = setTimeout(() => {
      this.flickerTimer = undefined
      this.applyLed(...this.ledState)
    }, ms)
  }

  setLed(color: string, mode: LedMode): void {
    this.ledState = [color, mode]
    if (!this.flickerTimer) this.applyLed(color, mode)
  }

  private applyLed(color: string, mode: LedMode): void {
    this.led?.material.color.set(color)
    if (this.modelLed) {
      this.modelLed.emissive.set(color)
      // Dark base colour so the unlit part of the ring reads as a dim ring, not a flat disc.
      this.modelLed.color.set(color).multiplyScalar(0.25)
    }
    this.ledAnim?.setMode(mode)
  }

  /** Debug/testing: hold an expression at a weight (null clears). */
  setExpressionOverride(name: string, weight: number | null): void {
    if (weight === null) this.exprOverrides.delete(name)
    else this.exprOverrides.set(name, weight)
  }

  playMotion(m: AvatarMotion): void {
    // The menu close-up has no room for full-body clips (a wave moves her head ~9 cm out of
    // the frame); answer with a small nod instead.
    if (this.look === 'menu' && !Gestures.has(m) && m !== 'none') m = 'nod'
    if (Gestures.has(m)) {
      this.gestures?.play(m)
      return
    }
    const clip = m !== 'none' ? this.clips.get(m) : undefined
    if (!clip || !this.mixer) return
    const action = this.mixer.clipAction(clip)
    action.reset()
    action.setLoop(THREE.LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    this.oneShot = true
    if (this.idle) action.crossFadeFrom(this.idle, 0.4, false)
  }

  /** Speak with real audio, or mime the words for roughly their reading time when there is none. */
  async speak(audio: ArrayBuffer | null, text: string, track?: SpeechTrack): Promise<void> {
    this.stopSpeaking()
    if (audio) {
      try {
        await this.lip.play(audio, track)
        return
      } catch (err) {
        console.warn('audio playback failed', err)
      }
    }
    const ms = Math.max(1200, [...text].length * 170)
    this.fakeTalkUntil = performance.now() + ms
    await new Promise((r) => setTimeout(r, ms))
  }

  /** Speak a line whose audio arrives in chunks (see speechStreams). */
  async speakStream(id: string, text: string): Promise<void> {
    this.stopSpeaking()
    let played = 0
    try {
      played = await this.lip.playStream(speechStreams.read(id))
    } catch (err) {
      console.warn('stream playback failed', err)
    }
    // No audio came (voice server down): mime the line instead.
    if (played === 0) await this.speak(null, text)
  }

  /** Her voice right now: whether audio is playing and its RMS (talk mode's echo estimate). */
  speechOutput(): { playing: boolean; rms: number } {
    return { playing: this.lip.playing, rms: this.lip.outputRms() }
  }

  stopSpeaking(): void {
    this.lip.stop()
    this.fakeTalkUntil = 0
  }

  private onMotionFinished = (e: { action: THREE.AnimationAction }): void => {
    if (!this.idle || e.action === this.idle) return
    this.oneShot = false
    this.idle.reset().play()
    this.idle.crossFadeFrom(e.action, 0.5, false)
  }

  private onPointer = (e: PointerEvent): void => {
    this.pointer.set(
      (e.clientX / window.innerWidth) * 2 - 1,
      -(e.clientY / window.innerHeight) * 2 + 1
    )
    const now = performance.now()
    this.pointerAt = now
    // Most pointer movement is ignored; once in a while she glances at it and looks back.
    if (now >= this.nextGlanceAt && now >= this.glanceUntil) {
      const rand = (r: number[]): number => r[0] + Math.random() * (r[1] - r[0])
      this.nextGlanceAt = now + rand(GLANCE_GAP_MS)
      if (Math.random() < GLANCE_CHANCE) {
        this.glanceUntil = now + rand(GLANCE_MS)
        if (Math.random() < GAZE_BLINK_CHANCE) this.expr?.blinkNow()
      }
    }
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
        emissiveIntensity: LED_INTENSITY,
        roughness: 0.2,
        toneMapped: false
      })
      mesh.material = mat
      found = mat
      this.ledAnim = new LedAnimator(mat, ringFrame(mesh.geometry), 'emissive')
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
    this.ledAnim = new LedAnimator(
      mesh.material,
      { center: new THREE.Vector3(), u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, 1, 0) },
      'alpha'
    )
  }

  /**
   * Frame head to waist. Distance is chosen so a FRAME_H × FRAME_W window around the upper body
   * fits whatever the stage aspect is (tall tiled windows included).
   */
  /** The user turned or zoomed the camera (double-click resets) */
  private userCamera = false

  /** Controller (right stick): turn the camera around her by these angles (radians). */
  orbitBy(dx: number, dy: number): void {
    if (this.pet || !this.active) return
    const off = this.camera.position.clone().sub(this.controls.target)
    const s = new THREE.Spherical().setFromVector3(off)
    s.theta -= dx
    s.phi = Math.min(this.controls.maxPolarAngle, Math.max(0.15, s.phi - dy))
    off.setFromSpherical(s)
    this.camera.position.copy(this.controls.target).add(off)
    this.userCamera = true
  }

  /** Controller (triggers): move the camera closer (f < 0) or further (f > 0). */
  dollyBy(f: number): void {
    if (this.pet || !this.active) return
    const off = this.camera.position.clone().sub(this.controls.target)
    const len = Math.min(
      this.controls.maxDistance,
      Math.max(this.controls.minDistance, off.length() * Math.exp(f))
    )
    this.camera.position.copy(this.controls.target).add(off.setLength(len))
    this.userCamera = true
  }

  /** Back to the automatic framing (the double-click, for the controller). */
  resetView(): void {
    this.reframe()
  }

  /** Double-click: back to the automatic framing. */
  private reframe = (): void => {
    this.userCamera = false
    this.frame()
  }

  private frame = (): void => {
    const close = this.pet || this.pip
    const menu = this.look === 'menu' || close
    // Menu: the game's shoulders-up portrait, pulled back so the whole face and head fit. Studio: head to waist.
    // Pet: a little wider than the menu so the whole head and shoulders fit the small window.
    const FRAME_H = close ? PET_FRAME.h : menu ? 0.38 : 1.0
    const FRAME_W = close ? PET_FRAME.w : menu ? 0.26 : 0.66
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))
    const dist = Math.max(FRAME_H / 2 / t, FRAME_W / 2 / (t * this.camera.aspect))
    const { x, y, z } = this.head
    if (close) {
      // Head and shoulders, aimed low enough that the subtitle and input sit on her chest.
      this.camera.position.set(x, y - PET_FRAME.drop + 0.03, z + dist)
      this.controls.target.set(x, y - PET_FRAME.drop, z)
    } else if (menu) {
      // Eye-level camera; eyes land about a third from the top like the menu shot.
      this.camera.position.set(x, y + 0.01, z + dist)
      this.controls.target.set(x, y - 0.02, z)
    } else {
      // Aim a little below the head so the HUD rows above and below stay clear of the face.
      this.camera.position.set(x, y - 0.1, z + dist)
      this.controls.target.set(x, y - 0.24, z)
    }
    this.controls.update()
  }

  /** Study pages: a small corner portrait (head and shoulders) beside the reader. */
  private pip = false
  setPip(on: boolean): void {
    if (on === this.pip) return
    this.pip = on
    this.resize()
    this.frame()
  }

  private resize(): void {
    // The canvas's own box (it fills the stage, or a corner box on study pages).
    const w = this.canvas.clientWidth || this.canvas.parentElement!.clientWidth
    const h = this.canvas.clientHeight || this.canvas.parentElement!.clientHeight
    this.renderer.setSize(w, h, false)
    this.menu.setSize(w, h)
    this.camera.aspect = w / Math.max(1, h)
    this.camera.updateProjectionMatrix()
    // Reframe for the new size unless the user has moved the camera. (Framing only at load
    // went wrong when the window manager resized the window after the model loaded: she then
    // stayed small, framed for the window's first size.)
    if (!this.userCamera) this.frame()
  }

  /**
   * Eye movements that carry the mood: small saccades always; pensive (and thinking) drifts
   * down and aside for a few seconds, then back to the user; uneasy glances away in quick,
   * wider saccades.
   */
  private updateMoodGaze(dt: number): void {
    const e = this.emotion
    const uneasy = e === 'uneasy'
    const pensive = e === 'pensive' || e === 'thinking'
    this.saccadeTimer -= dt
    if (this.saccadeTimer <= 0) {
      this.saccadeTimer = uneasy ? 0.5 + Math.random() * 0.8 : 2 + Math.random() * 3
      const amp = uneasy ? 2.5 : 1
      this.saccade.set(
        (Math.random() - 0.5) * 0.1 * amp,
        (Math.random() - 0.5) * 0.06 * amp - (uneasy ? 0.04 : 0)
      )
    }
    // The mood only steers the eyes while it still shows on the face, and "thinking" only
    // while something is actually running.
    const mood = (this.expr?.moodLevel ?? 0) > 0.5
    const wantsAway = mood && (uneasy || (pensive && (e !== 'thinking' || this.busy)))
    this.awayTimer -= dt
    if (!wantsAway && this.away.lengthSq() > 0 && this.awayTimer > 0.4) this.awayTimer = 0.4
    if (this.awayTimer <= 0) {
      const lookingAway = this.away.lengthSq() > 0
      if (wantsAway && pensive && !lookingAway) {
        // Down-left, down-right or straight down in turn; mostly she is with the user.
        const side = [-1, 1, 0][this.awaySide++ % 3]
        const x = side * (0.15 + Math.random() * 0.07)
        this.away.set(side === 0 ? (Math.random() - 0.5) * 0.06 : x, -0.08 - Math.random() * 0.06)
        this.awayTimer = 1.2 + Math.random() * 1.3
      } else if (wantsAway && uneasy && !lookingAway && Math.random() < 0.5) {
        this.away.set((Math.random() < 0.5 ? -1 : 1) * 0.2, -0.08)
        this.awayTimer = 0.7 + Math.random() * 0.6
      } else {
        this.away.set(0, 0)
        this.awayTimer = 3 + Math.random() * 3
      }
      // People often blink as their eyes jump to a new target.
      const nowAway = this.away.lengthSq() > 0
      if (nowAway !== lookingAway && Math.random() < GAZE_BLINK_CHANCE) this.expr?.blinkNow()
    }
  }

  /**
   * Extra head turn on top of the animation (call after the mixer): part of a cursor-following
   * gaze, or, while looking at the user, a correction that turns the animated head toward the
   * camera — the menu Chloe keeps eye contact with the player.
   */
  private updateHeadLook(dt: number, following: boolean): void {
    if (!this.gestures || !this.vrm) return
    let yaw = 0
    let pitch = 0
    if (following) {
      const d = this.lookTarget.position.clone().sub(this.head)
      yaw = Math.atan2(d.x, d.z) * HEAD_FOLLOW_SHARE
      pitch = -Math.atan2(d.y, Math.hypot(d.x, d.z)) * HEAD_FOLLOW_SHARE
    } else if (this.gaze === 'user') {
      const node = this.vrm.humanoid.getNormalizedBoneNode('head')
      if (node) {
        node.updateWorldMatrix(true, false)
        const pos = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld)
        const fwd = new THREE.Vector3(0, 0, 1).transformDirection(node.matrixWorld)
        // The head follows the mood's glance away a little, not the saccades.
        const d = this.camera.position
          .clone()
          .add(
            new THREE.Vector3(
              this.away.x * 0.6 + this.speechMotion.avert.x * 0.4,
              this.away.y * 0.6 + this.speechMotion.avert.y * 0.4,
              0
            )
          )
          .sub(pos)
          .normalize()
        yaw = (Math.atan2(d.x, d.z) - Math.atan2(fwd.x, fwd.z)) * EYE_CONTACT_SHARE
        pitch = -(Math.asin(d.y) - Math.asin(fwd.y)) * EYE_CONTACT_SHARE
      }
    }
    const clamp = (v: number): number => THREE.MathUtils.clamp(v, -HEAD_FOLLOW_MAX, HEAD_FOLLOW_MAX)
    // Critically damped spring: the head eases into a turn and out of it, a beat behind the eyes.
    const w = 2 * Math.PI * HEAD_SPRING_HZ
    const look = this.gestures.look
    const steps = Math.max(1, Math.ceil(dt / 0.01))
    for (let i = 0; i < steps; i++) {
      const h = dt / steps
      this.lookVel.yaw += (w * w * (clamp(yaw) - look.yaw) - 2 * w * this.lookVel.yaw) * h
      this.lookVel.pitch += (w * w * (clamp(pitch) - look.pitch) - 2 * w * this.lookVel.pitch) * h
      look.yaw += this.lookVel.yaw * h
      look.pitch += this.lookVel.pitch * h
    }
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop)
    this.timer.update()
    const dt = Math.min(this.timer.getDelta(), 0.1)
    const now = performance.now()
    if (!this.active) {
      // Nothing is drawn; only her voice level is read, for the ring that stands in for her.
      const talking = now < this.fakeTalkUntil
      const target = talking
        ? Math.max(0, Math.sin(now / 90) * 0.3 + Math.sin(now / 37) * 0.2 + 0.45)
        : this.lip.playing
          ? this.lip.volume()
          : 0
      this.voice += (target - this.voice) * Math.min(1, dt * 14)
      if (this.voice < 0.002) this.voice = 0
      this.onVoice?.(this.voice)
      setVoiceLevel(this.voice)
      return
    }

    // Gaze: glance toward the log panel while Claude works; otherwise follow a moving pointer,
    // and look back at the user (with small saccades) once it rests.
    const cam = this.camera.position
    const following =
      this.gaze === 'user' &&
      this.followCursor &&
      now < this.glanceUntil &&
      now - this.pointerAt < CURSOR_IDLE_MS
    this.updateMoodGaze(dt)
    // Safety net: never leave the gaze parked away from the user.
    this.offFor = this.away.lengthSq() > 0 ? this.offFor + dt : 0
    if (this.offFor > GAZE_RESET_S) {
      this.away.set(0, 0)
      this.awayTimer = 3 + Math.random() * 3
      this.offFor = 0
    }
    if (this.gaze === 'panel') {
      this.lookTarget.position.lerp(new THREE.Vector3(cam.x + 0.9, cam.y - 0.35, cam.z), dt * 3)
    } else if (following) {
      this.lookTarget.position.lerp(
        new THREE.Vector3(cam.x + this.pointer.x * 0.5, cam.y + this.pointer.y * 0.3, cam.z),
        dt * 5
      )
    } else {
      this.lookTarget.position.lerp(
        new THREE.Vector3(
          cam.x + this.saccade.x + this.away.x + this.speechMotion.avert.x,
          cam.y + this.saccade.y + this.away.y + this.speechMotion.avert.y,
          cam.z
        ),
        dt * 8
      )
    }
    const openOnly = (v: number): MouthFrame => {
      const shapes = Object.fromEntries(VISEMES.map((k) => [k, 0])) as MouthFrame['shapes']
      shapes.aa = v * 0.5
      return { shapes, jaw: v }
    }
    if (now < this.fakeTalkUntil) {
      this.mouth = openOnly(Math.max(0, Math.sin(now / 55) * 0.5 + Math.sin(now / 23) * 0.3 + 0.2))
    } else if (this.lipMode === 'volume') {
      this.mouth = openOnly(this.lip.volume() * 0.8)
    } else {
      this.mouth = this.lip.frame(dt)
    }
    // Lips can only press (m b p) or tuck (f v) once the jaw is nearly shut; until then ease them in.
    const shut = Math.max(0, Math.min(1, 1 - (this.faceRig?.jawAngle ?? 0) / 8))
    this.expr?.setMouth({
      ...this.mouth.shapes,
      PP: this.mouth.shapes.PP * shut,
      FF: this.mouth.shapes.FF * (0.4 + 0.6 * shut)
    })
    // Eyelids follow the gaze up and down.
    const toTarget = this.lookTarget.position.clone().sub(this.head)
    this.expr?.setGazePitch(Math.atan2(toTarget.y, Math.hypot(toTarget.x, toTarget.z)))
    // Brows, nods and blinks that follow the rhythm of what she says.
    const speaking = this.lip.playing || now < this.fakeTalkUntil
    const level = now < this.fakeTalkUntil ? 0 : this.lip.level
    setVoiceLevel(speaking ? (now < this.fakeTalkUntil ? 0.35 : this.lip.volume()) : 0)
    const hz = now < this.fakeTalkUntil ? null : this.lip.pitch()
    if (this.speechMotion.update(dt, level, speaking, hz)) this.expr?.blinkNow()
    this.expr?.setBrow(this.speechMotion.brow)
    if (this.gestures) {
      this.gestures.speechPitch = this.speechMotion.pitch
      this.gestures.speechLevel = speaking ? Math.min(1, 0.4 + level) : 0
      this.gestures.speechRoll = this.speechMotion.roll
    }
    this.expr?.update(dt)
    for (const [name, w] of this.exprOverrides) this.vrm?.expressionManager?.setValue(name, w)

    this.ledAnim?.update(dt)
    if (this.modelLed)
      this.modelLed.emissiveIntensity = LED_INTENSITY * (this.look === 'menu' ? MENU.ledScale : 1)
    this.controls.update()

    for (const [node, q] of this.basePose) node.quaternion.copy(q)
    this.mixer?.update(dt)
    for (const [node, q] of this.basePose) q.copy(node.quaternion)
    // The menu Chloe barely moves: keep only part of the animation's sway.
    if (this.look === 'menu') {
      const damp = this.oneShot ? MENU.oneShotDamp : MENU.idleDamp
      for (const [node, q] of this.stillPose) node.quaternion.slerp(q, damp)
    }
    this.updateHeadLook(dt, following)
    // The hand-to-chin pose only reads in the wide studio shot; in the close-up it crosses the face.
    this.gestures?.apply(dt, this.busy, this.look !== 'menu' && !this.pet)
    this.faceRig?.update(dt, {
      jaw: (this.mouth?.jaw ?? 0) * this.mouthGain,
      smile: this.expr?.smile ?? 0,
      talking: speaking,
      flare: this.speechMotion.flare
    })
    this.vrm?.update(dt)
    if (this.look === 'menu') this.backdrop?.update(dt, this.camera)
    // A 3D scan is drawing its environment map with the rest of the scene hidden.
    if (this.backdrop?.holding) return
    const thumb = !!this.thumbWant && this.look === 'menu'
    if (thumb && this.vrm) this.vrm.scene.visible = false
    if (this.look === 'menu') {
      this.menu.setFocusDistance(this.camera.position.distanceTo(this.head))
      this.menu.render()
    } else this.renderer.render(this.scene, this.camera)
    if (thumb) {
      if (this.vrm) this.vrm.scene.visible = this.modelVisible
      this.takeThumb()
    }
  }
}
