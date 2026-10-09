// Turn the GLB exported by xps_to_glb.py into a VRM 1.0 file by adding the VRMC_vrm extension:
// humanoid bone map, expressions bound to the baked morph targets, and bone-based look-at.
//   node glb_to_vrm.mjs <in.glb> <out.vrm> [name]
import { readFileSync, writeFileSync } from 'node:fs'

const [src, out, name = 'Chloe'] = process.argv.slice(2)

function readGlb(buf) {
  const jsonLen = buf.readUInt32LE(12)
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'))
  const binStart = 20 + jsonLen
  const binLen = buf.readUInt32LE(binStart)
  return { json, bin: buf.subarray(binStart + 8, binStart + 8 + binLen) }
}

function writeGlb(json, bin) {
  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8')
  const pad = (4 - (jsonBuf.length % 4)) % 4
  jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(pad, 0x20)])
  const binPad = (4 - (bin.length % 4)) % 4
  const binBuf = Buffer.concat([bin, Buffer.alloc(binPad)])
  const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length
  const header = Buffer.alloc(12)
  header.writeUInt32LE(0x46546c67, 0) // glTF
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(total, 8)
  const jh = Buffer.alloc(8)
  jh.writeUInt32LE(jsonBuf.length, 0)
  jh.writeUInt32LE(0x4e4f534a, 4) // JSON
  const bh = Buffer.alloc(8)
  bh.writeUInt32LE(binBuf.length, 0)
  bh.writeUInt32LE(0x004e4942, 4) // BIN
  return Buffer.concat([header, jh, jsonBuf, bh, binBuf])
}

// --- world positions of nodes (translation-only is enough for side detection) ---
function worldPositions(json) {
  const parent = new Map()
  json.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)))
  const cache = new Map()
  const pos = (i) => {
    if (cache.has(i)) return cache.get(i)
    const n = json.nodes[i]
    const t = n.translation ?? [0, 0, 0]
    const p = parent.has(i) ? pos(parent.get(i)) : [0, 0, 0]
    // Rest bones from Blender carry rotations too; compose properly via matrices would be exact,
    // but parents here only rotate helper bones, so accumulate rotated offsets.
    const rot = parent.has(i) ? worldRot(parent.get(i)) : [0, 0, 0, 1]
    const v = rotate(rot, t)
    const r = [p[0] + v[0], p[1] + v[1], p[2] + v[2]]
    cache.set(i, r)
    return r
  }
  const rcache = new Map()
  const worldRot = (i) => {
    if (rcache.has(i)) return rcache.get(i)
    const n = json.nodes[i]
    const q = n.rotation ?? [0, 0, 0, 1]
    const r = parent.has(i) ? mulQ(worldRot(parent.get(i)), q) : q
    rcache.set(i, r)
    return r
  }
  return json.nodes.map((_, i) => pos(i))
}
function mulQ(a, b) {
  const [ax, ay, az, aw] = a
  const [bx, by, bz, bw] = b
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz
  ]
}
function rotate(q, v) {
  const [x, y, z, w] = q
  const [vx, vy, vz] = v
  const ix = w * vx + y * vz - z * vy
  const iy = w * vy + z * vx - x * vz
  const iz = w * vz + x * vy - y * vx
  const iw = -x * vx - y * vy - z * vz
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x
  ]
}

const buf = readFileSync(src)
const { json, bin } = readGlb(buf)
const byName = new Map(json.nodes.map((n, i) => [n.name, i]))
const world = worldPositions(json)
const node = (n) => {
  const i = byName.get(n)
  if (i === undefined) throw new Error(`bone not found: ${n}`)
  return i
}

// Pick the left/right node among candidates by world X (+X is the character's left in VRM 1.0).
function sided(candidates) {
  const found = candidates.map((c) => byName.get(c)).filter((i) => i !== undefined)
  if (found.length !== 2) throw new Error(`need a pair for ${candidates.join('/')}, got ${found.length}`)
  const [a, b] = found
  return world[a][0] > world[b][0] ? { left: a, right: b } : { left: b, right: a }
}

const humanBones = {
  hips: { node: node('root_hips') },
  spine: { node: node('SpineBase') },
  chest: { node: node('Spine2') },
  upperChest: { node: node('Spine3') },
  neck: { node: node('Neck') },
  head: { node: node('Head') },
  jaw: { node: node('Jaw') }
}
const pairs = {
  Eye: ['Eye_L', 'Eye_R'],
  Shoulder: ['Clavicle_L', 'Clavicle_R'],
  UpperArm: ['UpperArm_L.001', 'UpperArm_L', 'UpperArm_R'],
  LowerArm: ['Forearm_L', 'Forearm_R'],
  Hand: ['Hand_L', 'Hand_R'],
  UpperLeg: ['Thigh_L', 'Thigh_R'],
  LowerLeg: ['Leg_L', 'Leg_R'],
  Foot: ['Foot_L', 'Foot_R'],
  Toes: ['Toe_L', 'Toe_R']
}
for (const [part, cands] of Object.entries(pairs)) {
  const { left, right } = sided(cands)
  humanBones[`left${part}`] = { node: left }
  humanBones[`right${part}`] = { node: right }
}
const fingers = {
  Thumb: ['Metacarpal', 'Proximal', 'Distal'],
  Index: ['Proximal', 'Intermediate', 'Distal'],
  Middle: ['Proximal', 'Intermediate', 'Distal'],
  Ring: ['Proximal', 'Intermediate', 'Distal'],
  Little: ['Proximal', 'Intermediate', 'Distal']
}
for (const [finger, segs] of Object.entries(fingers)) {
  const src = finger === 'Little' ? 'Pinky' : finger
  segs.forEach((seg, k) => {
    const { left, right } = sided([`Bip_F${src}0${k + 1}_L`, `Bip_F${src}0${k + 1}_R`])
    humanBones[`left${finger}${seg}`] = { node: left }
    humanBones[`right${finger}${seg}`] = { node: right }
  })
}

// --- expressions: bind every mesh that has a morph target with the preset's name ---
const PRESETS = ['happy', 'angry', 'sad', 'relaxed', 'surprised', 'aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight']
/** Extra emotions beyond the VRM presets (the app falls back when a model lacks them). */
const CUSTOM = [
  'uneasy',
  'pensive',
  'browUp',
  'blinkHalf',
  'lidUp',
  // Consonant mouth shapes (phoneme lip sync) and one-sided shapes (asymmetry)
  'PP',
  'FF',
  'TH',
  'DD',
  'kk',
  'CH',
  'SS',
  'RR',
  'happyL',
  'happyR',
  'browUpL',
  'browUpR',
  'smirkL',
  'smirkR'
]
const EMOTIONS = ['happy', 'angry', 'sad', 'relaxed', 'surprised', 'uneasy', 'pensive']
const preset = {}
const custom = {}
for (const p of [...PRESETS, ...CUSTOM]) {
  const binds = []
  json.nodes.forEach((n, ni) => {
    if (n.mesh === undefined) return
    const names = json.meshes[n.mesh].extras?.targetNames ?? []
    const idx = names.indexOf(p)
    if (idx >= 0) binds.push({ node: ni, index: idx, weight: 1 })
  })
  if (binds.length)
    (CUSTOM.includes(p) ? custom : preset)[p] = {
      morphTargetBinds: binds,
      isBinary: false,
      overrideBlink: EMOTIONS.includes(p) ? 'blend' : 'none',
      overrideLookAt: 'none',
      overrideMouth: 'none'
    }
}

// --- look-at: eyes are real bones with the eyeballs skinned to them ---
const head = world[humanBones.head.node]
const eyes = [world[humanBones.leftEye.node], world[humanBones.rightEye.node]]
const eyeMid = [0, 1, 2].map((k) => (eyes[0][k] + eyes[1][k]) / 2)
const lookAt = {
  offsetFromHeadBone: [0, eyeMid[1] - head[1], eyeMid[2] - head[2]],
  type: 'bone',
  rangeMapHorizontalInner: { inputMaxValue: 90, outputScale: 14 },
  rangeMapHorizontalOuter: { inputMaxValue: 90, outputScale: 16 },
  rangeMapVerticalDown: { inputMaxValue: 90, outputScale: 10 },
  rangeMapVerticalUp: { inputMaxValue: 90, outputScale: 10 }
}

// --- materials: cut-out hair and lashes ---
for (const m of json.materials ?? []) {
  if (['hair', 'lashes', 'brows'].includes(m.name)) {
    m.alphaMode = 'MASK'
    // Lower cutoff keeps more of the fine strands; the viewer adds alpha-to-coverage on top.
    m.alphaCutoff = m.name === 'hair' ? 0.3 : 0.4
    m.doubleSided = true
  }
  // The rip's hair texture is grey; the game tints it in its hair shader. Bake the honey-blonde
  // tint (linear factors, measured against the main-menu references) into the base colour.
  const tint = (factor, extra = {}) =>
    (m.pbrMetallicRoughness = { ...(m.pbrMetallicRoughness ?? {}), baseColorFactor: factor, ...extra })
  // The look tuning below is Chloe's (other rips keep their own colours).
  if (name === 'Chloe') {
    if (m.name === 'hair') tint([1.35, 1.0, 0.6, 1])
    // Eyes: the menu Chloe has pale blue-grey irises and wet, mirror-like corneas.
    if (m.name === 'eyes') tint([0.9, 1.0, 1.15, 1], { roughnessFactor: 0.08 })
    // The inner-eye corner texture reads magenta under bright light; pull it toward flesh pink.
    if (m.name === 'caruncle') tint([0.95, 0.9, 0.8, 1])
    // Skin: slightly cooler and less red, toward the menu shot's porcelain tone.
    if (['head', 'body', 'arms'].includes(m.name)) tint([0.95, 0.97, 1.0, 1])
  } else {
    if (m.name === 'eyes') tint([1, 1, 1, 1], { roughnessFactor: 0.08 })
    // Connor's dark brown hair read grey under the bright menu light.
    if (m.name === 'hair') tint([0.45, 0.36, 0.3, 1])
    if (m.name === 'brows') tint([0.55, 0.45, 0.4, 1])
    // Connor's charcoal jacket: the bright menu room washed it out to light grey.
    if (m.name === 'jacket') tint([0.42, 0.42, 0.44, 1], { roughnessFactor: 0.75 })
  }
}

json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), 'VRMC_vrm'])]
json.extensions = {
  ...(json.extensions ?? {}),
  VRMC_vrm: {
    specVersion: '1.0',
    meta: {
      name,
      version: '1',
      authors: ['Quantic Dream (game asset), converted locally'],
      licenseUrl: 'https://vrm.dev/licenses/1.0/',
      avatarPermission: 'onlyAuthor',
      allowExcessivelyViolentUsage: false,
      allowExcessivelySexualUsage: false,
      commercialUsage: 'personalNonProfit',
      allowPoliticalOrReligiousUsage: false,
      allowAntisocialOrHateUsage: false,
      creditNotation: 'required',
      allowRedistribution: false,
      modification: 'prohibited'
    },
    humanoid: { humanBones },
    expressions: { preset, custom },
    lookAt
  }
}

writeFileSync(out, writeGlb(json, bin))
console.log(
  `[vrm] ${out}: ${Object.keys(humanBones).length} human bones, expressions: ${[...Object.keys(preset), ...Object.keys(custom)].join(', ')}`
)
