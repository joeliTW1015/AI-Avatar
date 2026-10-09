import * as THREE from 'three'
import type { SparkRenderer, SplatMesh } from '@sparkjsdev/spark'
import type { SplatMeta, SplatPlacement, SplatSceneId } from '../../../shared/scenes'
import { sceneUrl } from './scenes'

/** Her head, and about where the menu camera stands (stage/viewer.ts frame()) */
export const HEAD = new THREE.Vector3(0, 1.45, 0)
const EYE = new THREE.Vector3(0, 1.45, 1.0)
/** How far a scan may reach from the camera: inside its far plane (20) */
const MAX_REACH = 12
/** Splats looked at to place a scan (a sample of big files is enough) */
const SAMPLE = 200_000

/** Spark (2.7 MB with its wasm) loads only when the first scan is shown. */
let spark: Promise<typeof import('@sparkjsdev/spark')> | null = null
export const sparkModule = (): Promise<typeof import('@sparkjsdev/spark')> =>
  (spark ??= import('@sparkjsdev/spark'))

type Placed = Required<Pick<SplatPlacement, 'flip' | 'position' | 'yaw' | 'scale' | 'backdrop'>>

/**
 * Where a scan goes when scene.json doesn't say: one captured from inside (the capture origin
 * lies within it — a room, a street, a generated world) puts its origin where the stage camera
 * stands, so she stands in it; anything else (an object, a place seen from outside) is set
 * behind her, a few metres across. Extents are 10–90 % quantiles, so floaters don't count.
 * A guess: a scan whose origin is a viewpoint outside it (the fetched fireplace) needs its
 * placement in scene.json.
 * Also picks a colour for the holes: the scan's average, darkened.
 */
function autoPlace(mesh: SplatMesh, meta: SplatMeta): Placed {
  const flip = meta.flip ?? true
  const total = mesh.packedSplats?.numSplats ?? mesh.extSplats?.numSplats ?? SAMPLE
  const step = Math.max(1, Math.floor(total / SAMPLE))
  const xs: number[] = []
  const ys: number[] = []
  const zs: number[] = []
  const sum = new THREE.Color(0, 0, 0)
  mesh.forEachSplat((i, c, _s, _q, opacity, color) => {
    if (i % step || opacity < 0.2) return
    xs.push(c.x)
    ys.push(flip ? -c.y : c.y)
    zs.push(flip ? -c.z : c.z)
    sum.r += color.r
    sum.g += color.g
    sum.b += color.b
  })
  const n = Math.max(1, xs.length)
  const q = (a: number[], f: number): number => {
    a.sort((x, y) => x - y)
    return a[Math.floor(f * (a.length - 1))] ?? 0
  }
  const lo = new THREE.Vector3(q(xs, 0.1), q(ys, 0.1), q(zs, 0.1))
  const hi = new THREE.Vector3(q(xs, 0.9), q(ys, 0.9), q(zs, 0.9))
  const backdrop =
    '#' + new THREE.Color(sum.r / n, sum.g / n, sum.b / n).multiplyScalar(0.7).getHexString()
  const inside = lo.x < 0 && hi.x > 0 && lo.y < 0 && hi.y > 0 && lo.z < 0 && hi.z > 0
  if (inside) {
    const reach = Math.max(-lo.x, hi.x, -lo.z, hi.z, 1e-3)
    const scale = Math.min(1, MAX_REACH / reach)
    return { flip, position: EYE.toArray(), yaw: 0, scale, backdrop }
  }
  const center = lo.clone().add(hi).multiplyScalar(0.5)
  const half = hi.clone().sub(lo).multiplyScalar(0.5)
  // Real size (captures are in metres), only shrunk when it would not fit behind her.
  const scale = Math.min(1, 3 / Math.max(half.x, half.y, half.z, 1e-3))
  const position = new THREE.Vector3(0, 1.2, -4).sub(center.multiplyScalar(scale))
  return { flip, position: position.toArray(), yaw: 0, scale, backdrop }
}

export interface LoadedSplat {
  mesh: SplatMesh
  /** Lights her: the scan rendered round her head */
  env: THREE.Texture
  backdrop: string
}

/**
 * Load a scan, place it (working out and saving the placement the first time) and render its
 * surroundings into an environment map for her reflections. `stage` hides everything else in
 * the scene while the map is drawn.
 */
export async function loadSplat(
  id: SplatSceneId,
  meta: SplatMeta,
  renderer: SparkRenderer,
  scene: THREE.Scene,
  stage: { hideAllBut: (keep: THREE.Object3D[]) => () => void }
): Promise<LoadedSplat> {
  const { SplatMesh } = await sparkModule()
  const mesh = new SplatMesh({ url: sceneUrl(id, meta.file), fileName: meta.file })
  await mesh.initialized
  // Work out (and save) whatever scene.json leaves out; what it says wins.
  const given = !!meta.position && meta.scale !== undefined
  let placed: Placed = {
    flip: meta.flip ?? true,
    position: meta.position ?? [0, 0, 0],
    yaw: meta.yaw ?? 0,
    scale: meta.scale ?? 1,
    backdrop: meta.backdrop ?? ''
  }
  if (!given || !meta.backdrop) {
    const auto = autoPlace(mesh, meta)
    placed = given ? { ...placed, backdrop: meta.backdrop || auto.backdrop } : auto
    if (meta.backdrop) placed.backdrop = meta.backdrop
    void window.api.scenesUpdate(id, placed)
  }
  const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), placed.yaw)
  const flip = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    placed.flip ? Math.PI : 0
  )
  mesh.quaternion.copy(turn.multiply(flip))
  mesh.position.fromArray(placed.position)
  mesh.scale.setScalar(placed.scale)
  mesh.updateMatrixWorld(true)

  // Her reflections and ambient light come from the scan itself, seen from her head.
  scene.add(mesh)
  const restore = stage.hideAllBut([mesh, renderer])
  let env: THREE.Texture
  try {
    env = await renderer.renderEnvMap({
      scene,
      worldCenter: HEAD,
      hideObjects: [],
      update: true
    })
  } finally {
    restore()
    mesh.removeFromParent()
  }
  return { mesh, env, backdrop: placed.backdrop }
}
