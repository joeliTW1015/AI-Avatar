import * as THREE from 'three'

/**
 * Material upgrades for a realistic model (Chloe): skin that scatters light, a second oily
 * specular lobe with pores, and hair with strand highlights and soft edges. Materials are found
 * by name; models without them are left alone. Tuning values are grouped here.
 */
export const SKIN = {
  names: /^(head|body|arms|skin)$/i,
  /** Per-channel wrap of diffuse light round the terminator (red scatters furthest) */
  wrap: [0.45, 0.2, 0.15],
  /** Oily top layer and its pore normals */
  clearcoat: 0.12,
  clearcoatRoughness: 0.35,
  poreRepeat: 40,
  poreStrength: 0.35,
  /** Peach-fuzz sheen */
  sheen: 0.2,
  sheenColor: 0xffd9cc,
  sheenRoughness: 0.6
}

export const HAIR = {
  names: /^hair$/i,
  /** Solid pass cutoff; the blended edge pass draws everything below it */
  solidCutoff: 0.5,
  /** Kajiya-Kay strand highlights: primary (white, tight) and secondary (tinted, broad) */
  // Tuned against the main-menu references: a faint white sheen and a warmer, broader gold one
  // (a strong white lobe made the crown look grey).
  spec1: { strength: 0.2, power: 110, shift: -0.08 },
  spec2: { strength: 0.32, power: 22, shift: 0.12, tint: [1.0, 0.78, 0.5] },
  /** Highlight light direction in view space (from the upper left, like the key light) */
  lightDir: [-0.35, 0.75, 0.55]
}

/** A small tileable normal map of skin pores (random dimples), generated once. */
function poreNormalMap(): THREE.CanvasTexture {
  const n = 256
  const height = new Float32Array(n * n)
  for (let i = 0; i < 900; i++) {
    const cx = Math.random() * n
    const cy = Math.random() * n
    const r = 1 + Math.random() * 1.8
    for (let y = -4; y <= 4; y++)
      for (let x = -4; x <= 4; x++) {
        const d2 = (x * x + y * y) / (r * r)
        const px = (Math.floor(cx) + x + n) % n
        const py = (Math.floor(cy) + y + n) % n
        height[py * n + px] -= Math.exp(-d2)
      }
  }
  const cv = document.createElement('canvas')
  cv.width = cv.height = n
  const g = cv.getContext('2d')!
  const img = g.createImageData(n, n)
  const h = (x: number, y: number): number => height[((y + n) % n) * n + ((x + n) % n)]
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * 0.5
      const dy = (h(x, y + 1) - h(x, y - 1)) * 0.5
      const len = Math.hypot(dx, dy, 1)
      const o = (y * n + x) * 4
      img.data[o] = ((-dx / len) * 0.5 + 0.5) * 255
      img.data[o + 1] = ((-dy / len) * 0.5 + 0.5) * 255
      img.data[o + 2] = (1 / len) * 0.5 * 255 + 127
      img.data[o + 3] = 255
    }
  g.putImageData(img, 0, 0)
  const tex = new THREE.CanvasTexture(cv)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(SKIN.poreRepeat, SKIN.poreRepeat)
  tex.colorSpace = THREE.NoColorSpace
  return tex
}

/**
 * RE_Direct_Physical with wrapped, per-channel diffuse (a cheap subsurface-scattering look).
 * Only the diffuse term wraps: specular must keep the plain N·L, or light from behind the
 * terminator blows the GGX term up into bright red sparkles.
 */
function wrappedLightsChunk(): string {
  const chunk = THREE.ShaderChunk.lights_physical_pars_fragment
  const from =
    'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );'
  if (!chunk.includes(from)) {
    console.warn('skin: three.js lighting chunk changed; subsurface wrap disabled')
    return chunk
  }
  return chunk.replace(
    from,
    `float skinNL = dot( geometryNormal, directLight.direction );
	vec3 skinIrradiance = saturate( ( vec3( skinNL ) + uSkinWrap ) / ( 1.0 + uSkinWrap ) ) * directLight.color;
	reflectedLight.directDiffuse += skinIrradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );`
  )
}

function upgradeSkin(mesh: THREE.Mesh, pores: THREE.Texture): void {
  const old = mesh.material as THREE.MeshStandardMaterial
  const m = new THREE.MeshPhysicalMaterial({
    name: old.name,
    color: old.color,
    map: old.map,
    normalMap: old.normalMap,
    normalScale: old.normalScale,
    roughness: old.roughness,
    roughnessMap: old.roughnessMap,
    metalness: old.metalness,
    metalnessMap: old.metalnessMap,
    side: old.side,
    clearcoat: SKIN.clearcoat,
    clearcoatRoughness: SKIN.clearcoatRoughness,
    clearcoatNormalMap: pores,
    clearcoatNormalScale: new THREE.Vector2(SKIN.poreStrength, SKIN.poreStrength),
    sheen: SKIN.sheen,
    sheenColor: new THREE.Color(SKIN.sheenColor),
    sheenRoughness: SKIN.sheenRoughness
  })
  const lights = wrappedLightsChunk()
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uSkinWrap = { value: new THREE.Vector3(...SKIN.wrap) }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSkinWrap;')
      .replace('#include <lights_physical_pars_fragment>', lights)
  }
  mesh.material = m
  old.dispose()
}

/** Strand highlights: two shifted Kajiya-Kay lobes along the hair's UV direction. */
function addStrandHighlights(mat: THREE.MeshStandardMaterial): void {
  const s1 = HAIR.spec1
  const s2 = HAIR.spec2
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHairLight = { value: new THREE.Vector3(...HAIR.lightDir).normalize() }
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uHairLight;
        float kkLobe( vec3 T, vec3 N, vec3 H, float shift, float power ) {
          vec3 t = normalize( T + shift * N );
          float th = dot( t, H );
          return pow( sqrt( max( 0.0, 1.0 - th * th ) ), power );
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `{
          // Strand direction from how the UV's v coordinate runs across the screen.
          vec3 dpx = dFdx( -vViewPosition ), dpy = dFdy( -vViewPosition );
          vec2 duvx = dFdx( vMapUv ), duvy = dFdy( vMapUv );
          vec3 T = normalize( dpx * duvy.x - dpy * duvx.x + 1e-6 );
          vec3 V = normalize( vViewPosition );
          vec3 H = normalize( uHairLight + V );
          float lum = dot( diffuseColor.rgb, vec3( 0.3, 0.59, 0.11 ) );
          outgoingLight += vec3( ${s1.strength.toFixed(3)} ) * kkLobe( T, normal, H, ${s1.shift.toFixed(3)}, ${s1.power.toFixed(1)} );
          outgoingLight += vec3( ${s2.tint.map((v) => v.toFixed(3)).join(', ')} ) * ${s2.strength.toFixed(3)} * lum
            * kkLobe( T, normal, H, ${s2.shift.toFixed(3)}, ${s2.power.toFixed(1)} );
        }
        #include <opaque_fragment>`
      )
  }
  mat.needsUpdate = true
}

/**
 * Hair in two passes: the solid core (alpha test, writes depth) and a blended pass for the soft,
 * semi-transparent strand ends (no depth write, drawn after).
 */
function refineHair(mesh: THREE.SkinnedMesh): void {
  const solid = mesh.material as THREE.MeshStandardMaterial
  if (!solid.map) return
  solid.alphaTest = HAIR.solidCutoff
  addStrandHighlights(solid)
  const edgeMat = solid.clone()
  edgeMat.alphaTest = 0.02
  edgeMat.alphaToCoverage = false
  edgeMat.transparent = true
  edgeMat.depthWrite = false
  addStrandHighlights(edgeMat)
  const edge = new THREE.SkinnedMesh(mesh.geometry, edgeMat)
  edge.name = `${mesh.name}_edge`
  edge.bind(mesh.skeleton, mesh.bindMatrix)
  edge.frustumCulled = false
  // Share expression weights if the hair has any morph targets.
  if (mesh.morphTargetInfluences) {
    edge.morphTargetInfluences = mesh.morphTargetInfluences
    edge.morphTargetDictionary = mesh.morphTargetDictionary
  }
  edge.renderOrder = 1
  edge.castShadow = false
  edge.receiveShadow = true
  mesh.parent?.add(edge)
  edge.position.copy(mesh.position)
  edge.quaternion.copy(mesh.quaternion)
  edge.scale.copy(mesh.scale)
}

/** Apply the skin and hair upgrades to a loaded model; returns how many meshes changed. */
export function refineMaterials(root: THREE.Object3D): number {
  const pores = poreNormalMap()
  const skin: THREE.Mesh[] = []
  const hair: THREE.SkinnedMesh[] = []
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || Array.isArray(mesh.material)) return
    const name = mesh.material.name
    if (
      SKIN.names.test(name) &&
      (mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial
    )
      skin.push(mesh)
    else if (HAIR.names.test(name) && (mesh as THREE.SkinnedMesh).isSkinnedMesh)
      hair.push(mesh as THREE.SkinnedMesh)
  })
  for (const m of skin) upgradeSkin(m, pores)
  for (const h of hair) refineHair(h)
  return skin.length + hair.length
}
