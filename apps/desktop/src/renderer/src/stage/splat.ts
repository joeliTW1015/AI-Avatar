import * as THREE from 'three'
import type { SparkRenderer, SplatMesh } from '@sparkjsdev/spark'
import type { SplatMeta, SplatPlacement, SplatSceneId } from '../../../shared/scenes'
import { sceneUrl } from './scenes'

/** Her head, and about where the menu camera stands (stage/viewer.ts frame()) */
export const HEAD = new THREE.Vector3(0, 1.45, 0)
const EYE = new THREE.Vector3(0, 1.45, 1.0)
/** How far an auto-placed scan may reach from the camera (it is behind her, not the horizon) */
const MAX_REACH = 12
/** Splats looked at to place a scan (a sample of big files is enough) */
const SAMPLE = 200_000
/** Behind a streamed scan until someone picks a colour */
const PAGED_BACKDROP = '#3a3a3a'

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
  placement: Placement
}

/** A scan's full placement (scene.json, with the gaps filled) */
export type Placement = Placed

/** Put a scan where its placement says: T(position) · Ry(yaw) · flip · S(scale) */
export function applyPlacement(mesh: THREE.Object3D, p: Placement): void {
  const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw)
  const flip = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    p.flip ? Math.PI : 0
  )
  mesh.quaternion.copy(turn.multiply(flip))
  mesh.position.fromArray(p.position)
  mesh.scale.setScalar(p.scale)
  mesh.updateMatrixWorld(true)
}

/**
 * Her reflections and ambient light come from the scan itself, seen from her head: everything
 * else is hidden (and the stage held) while the cube map is drawn.
 */
export async function scanEnv(
  mesh: SplatMesh,
  renderer: SparkRenderer,
  scene: THREE.Scene,
  stage: { hideAllBut: (keep: THREE.Object3D[]) => () => void }
): Promise<THREE.Texture> {
  const parent = mesh.parent
  scene.add(mesh)
  const restore = stage.hideAllBut([mesh, renderer])
  try {
    return await renderer.renderEnvMap({ scene, worldCenter: HEAD, hideObjects: [], update: true })
  } finally {
    restore()
    if (parent) parent.add(mesh)
    else mesh.removeFromParent()
  }
}

/**
 * Load a scan, place it (working out and saving the placement the first time) and render its
 * surroundings into an environment map for her. A .rad (Spark LoD, from build-lod.sh) streams in
 * pages and can't be walked splat by splat: it starts where the camera stands, flipped, and is
 * placed by hand (the Adjust panel).
 */
export async function loadSplat(
  id: SplatSceneId,
  meta: SplatMeta,
  renderer: SparkRenderer,
  scene: THREE.Scene,
  stage: { hideAllBut: (keep: THREE.Object3D[]) => () => void }
): Promise<LoadedSplat> {
  const { SplatMesh } = await sparkModule()
  const paged = meta.file.toLowerCase().endsWith('.rad')
  const mesh = new SplatMesh({
    url: sceneUrl(id, meta.file),
    fileName: meta.file,
    ...(paged ? { paged: true } : {})
  })
  await mesh.initialized
  // Work out (and save) whatever scene.json leaves out; what it says wins.
  const given = !!meta.position && meta.scale !== undefined
  let placed: Placed = {
    flip: meta.flip ?? true,
    position: meta.position ?? EYE.toArray(),
    yaw: meta.yaw ?? 0,
    scale: meta.scale ?? 1,
    backdrop: meta.backdrop ?? PAGED_BACKDROP
  }
  if (!paged && (!given || !meta.backdrop)) {
    const auto = autoPlace(mesh, meta)
    placed = given ? { ...placed, backdrop: meta.backdrop || auto.backdrop } : auto
    if (meta.backdrop) placed.backdrop = meta.backdrop
  }
  if (!given || !meta.backdrop) void window.api.scenesUpdate(id, placed)
  applyPlacement(mesh, placed)
  const env = await scanEnv(mesh, renderer, scene, stage)
  return { mesh, env, placement: placed }
}
