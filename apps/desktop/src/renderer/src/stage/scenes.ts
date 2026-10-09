import { isSplatScene, splatSlug, type BuiltinSceneId, type SceneId } from '../../../shared/scenes'

/** Lights and grade of a scene (the menu look's rig, recoloured per place) */
export interface Lighting {
  exposure: number
  /** Image-based light from the scene's environment */
  env: number
  key: { color: number; intensity: number }
  hemi: { sky: number; ground: number; intensity: number }
  /** The two rim lights behind her */
  rims: [{ color: number; intensity: number }, { color: number; intensity: number }]
  tint: [number, number, number]
  /** Milky edge haze and its colour */
  haze: number
  hazeColor: [number, number, number]
  bloom: number
  /** Lens blur of what lies far behind her, × MENU.dof.maxblur (photos 1; sharper 3D scans less) */
  backBlur: number
}

export interface SceneLook {
  id: SceneId
  /**
   * pano: a 360° photo (assets/scenes/<id>/bg.jpg, lit by env.hdr); window: the same plus a
   * floor-to-ceiling window in front of it; space: a generated starfield, Earth and a station
   * window; screen: a flat backdrop drawn on a canvas (the window light and the colours);
   * splat: a 3D scan (Gaussian splats, ~/AI_Avatar/Scenes/<slug>/) in front of a flat colour.
   */
  kind: 'pano' | 'window' | 'space' | 'screen' | 'splat'
  /** Point of the photo behind her (0…1 across the image) and how far down to look (rad) */
  center?: number
  pitch?: number
  /** Lens blur of the photo (log2 of the disc radius, ~3 = a portrait lens wide open); 0 = sharp */
  blur: number
  /** Brightness of the background itself */
  gain: number
  /** screen: colours of the backdrop (centre glow → edge) */
  colors?: [string, string]
  light: Lighting
}

/** The game's main-menu values (menuLook.ts MENU), the default rig */
export const MENU_LIGHT: Lighting = {
  exposure: 1.0,
  env: 0.7,
  key: { color: 0xfbfcff, intensity: 1.55 },
  hemi: { sky: 0xf4f8ff, ground: 0xc8d2dc, intensity: 1.1 },
  rims: [
    { color: 0xffffff, intensity: 2.2 },
    { color: 0xeef6ff, intensity: 1.6 }
  ],
  tint: [0.99, 1.0, 1.03],
  haze: 0.06,
  hazeColor: [0.93, 0.96, 1.0],
  bloom: 0.25,
  backBlur: 1
}

const light = (l: Partial<Lighting>): Lighting => ({ ...MENU_LIGHT, ...l })

/** A light colour backdrop: soft studio light, little haze */
const pale = (tint: [number, number, number]): Lighting => light({ tint, haze: 0.03, env: 0.75 })

/** A dark colour backdrop: a rim-lit portrait */
const dark = (sky: number, rim: number, hazeColor: [number, number, number]): Lighting =>
  light({
    key: { color: 0xf6f8ff, intensity: 1.45 },
    hemi: { sky, ground: 0x15181d, intensity: 0.55 },
    rims: [
      { color: rim, intensity: 2.6 },
      { color: 0xffffff, intensity: 1.4 }
    ],
    tint: [1, 1, 1.01],
    haze: 0.02,
    hazeColor,
    env: 0.45,
    bloom: 0.3
  })

/** A 3D scan: lit mostly by its own environment (rendered from the splats around her head) */
const SPLAT_LIGHT: Lighting = light({
  key: { color: 0xfbfaf6, intensity: 1.35 },
  hemi: { sky: 0xf0f2f4, ground: 0x8a8580, intensity: 0.7 },
  rims: [
    { color: 0xffffff, intensity: 1.8 },
    { color: 0xf2f4f8, intensity: 1.2 }
  ],
  tint: [1, 1, 1],
  haze: 0.03,
  hazeColor: [0.95, 0.95, 0.95],
  env: 1.0,
  bloom: 0.22,
  backBlur: 0.35
})

const SPLAT_DARK_LIGHT: Lighting = light({
  key: { color: 0xfff4e8, intensity: 1.3 },
  hemi: { sky: 0x8a8f99, ground: 0x2a2622, intensity: 0.5 },
  rims: [
    { color: 0xffe6c8, intensity: 2.2 },
    { color: 0xffffff, intensity: 1.2 }
  ],
  tint: [1, 1, 1],
  haze: 0.015,
  hazeColor: [0.12, 0.11, 0.1],
  env: 1.1,
  bloom: 0.3,
  backBlur: 0.35
})

export const SCENE_LOOKS: Record<BuiltinSceneId, SceneLook> = {
  'window-light': { id: 'window-light', kind: 'screen', blur: 0, gain: 1, light: MENU_LIGHT },
  cafe: {
    id: 'cafe',
    kind: 'pano',
    center: 0.58,
    pitch: -0.05,
    blur: 3.1,
    gain: 0.95,
    light: light({
      key: { color: 0xfff0dc, intensity: 1.45 },
      hemi: { sky: 0xffeedd, ground: 0x8a6a50, intensity: 0.85 },
      rims: [
        { color: 0xffdcb0, intensity: 1.8 },
        { color: 0xfff1dd, intensity: 1.1 }
      ],
      tint: [1.03, 1.0, 0.96],
      haze: 0.03,
      hazeColor: [1.0, 0.95, 0.88],
      env: 0.8
    })
  },
  forest: {
    id: 'forest',
    kind: 'pano',
    center: 0.55,
    blur: 2.9,
    gain: 1,
    light: light({
      key: { color: 0xeef3f0, intensity: 1.3 },
      hemi: { sky: 0xe4ece9, ground: 0x56604f, intensity: 0.95 },
      rims: [
        { color: 0xf4f8f6, intensity: 1.7 },
        { color: 0xe2ece6, intensity: 1.1 }
      ],
      tint: [0.98, 1.01, 1.0],
      haze: 0.09,
      hazeColor: [0.92, 0.95, 0.93],
      env: 0.9
    })
  },
  lake: {
    id: 'lake',
    kind: 'pano',
    center: 0.7,
    blur: 2.9,
    gain: 1,
    light: light({
      key: { color: 0xfff6e8, intensity: 1.6 },
      hemi: { sky: 0xdcecff, ground: 0x7d8a6a, intensity: 1.0 },
      rims: [
        { color: 0xfff3df, intensity: 2.1 },
        { color: 0xe8f2ff, intensity: 1.3 }
      ],
      tint: [1.01, 1.0, 0.99],
      haze: 0.04,
      env: 0.85
    })
  },
  valley: {
    id: 'valley',
    kind: 'pano',
    center: 0.68,
    pitch: 0.04,
    blur: 2.8,
    gain: 1,
    light: light({
      key: { color: 0xfff1e4, intensity: 1.35 },
      hemi: { sky: 0xf2e6e4, ground: 0x6b6a78, intensity: 0.8 },
      rims: [
        { color: 0xffc896, intensity: 2.2 },
        { color: 0xd8e2ff, intensity: 1.1 }
      ],
      tint: [1.01, 0.99, 0.99],
      haze: 0.05,
      hazeColor: [1.0, 0.92, 0.9],
      env: 0.8
    })
  },
  garden: {
    id: 'garden',
    kind: 'pano',
    center: 0.67,
    pitch: -0.1,
    blur: 3.0,
    gain: 1,
    light: light({
      key: { color: 0xfff4e4, intensity: 1.6 },
      hemi: { sky: 0xe6f2ff, ground: 0x6f7d5c, intensity: 1.0 },
      rims: [
        { color: 0xfff2dc, intensity: 2.1 },
        { color: 0xe8f6e8, intensity: 1.3 }
      ],
      tint: [1.0, 1.01, 0.99],
      haze: 0.04,
      hazeColor: [0.95, 0.98, 0.94],
      env: 0.85
    })
  },
  'city-night': {
    id: 'city-night',
    kind: 'window',
    center: 0.6,
    pitch: 0.02,
    blur: 2.8,
    gain: 1.05,
    light: light({
      exposure: 0.95,
      key: { color: 0xe4eaff, intensity: 1.1 },
      hemi: { sky: 0x5a6680, ground: 0x1c1f26, intensity: 0.55 },
      rims: [
        { color: 0xffb27a, intensity: 1.6 },
        { color: 0x86acff, intensity: 1.9 }
      ],
      tint: [0.99, 1.0, 1.05],
      haze: 0.0,
      hazeColor: [0.1, 0.12, 0.2],
      env: 0.55,
      bloom: 0.45
    })
  },
  fireplace: {
    id: 'fireplace',
    kind: 'pano',
    center: 0.54,
    pitch: -0.32,
    blur: 3.1,
    gain: 0.72,
    light: light({
      key: { color: 0xfff0e0, intensity: 1.4 },
      hemi: { sky: 0x8a7464, ground: 0x2a1d16, intensity: 0.65 },
      rims: [
        { color: 0xffa868, intensity: 2.2 },
        { color: 0xffe2c4, intensity: 0.9 }
      ],
      tint: [1.02, 1.0, 0.96],
      haze: 0.0,
      hazeColor: [0.3, 0.2, 0.12],
      env: 0.65,
      bloom: 0.35
    })
  },
  'space-station': {
    id: 'space-station',
    kind: 'space',
    blur: 0,
    gain: 1,
    light: light({
      key: { color: 0xfff8f0, intensity: 2.0 },
      hemi: { sky: 0x8fb0ff, ground: 0x101420, intensity: 0.4 },
      rims: [
        { color: 0x9cc4ff, intensity: 2.2 },
        { color: 0xffffff, intensity: 1.0 }
      ],
      tint: [0.98, 1.0, 1.04],
      haze: 0.0,
      hazeColor: [0.05, 0.07, 0.12],
      env: 0.4,
      bloom: 0.4
    })
  },
  'color-white': {
    id: 'color-white',
    kind: 'screen',
    blur: 0,
    gain: 1,
    colors: ['#fbfcfd', '#dfe4ea'],
    light: pale([1, 1, 1.01])
  },
  'color-graphite': {
    id: 'color-graphite',
    kind: 'screen',
    blur: 0,
    gain: 1,
    colors: ['#646a72', '#24272b'],
    light: dark(0x8a929c, 0xe8eef6, [0.2, 0.21, 0.23])
  },
  'color-ice': {
    id: 'color-ice',
    kind: 'screen',
    blur: 0,
    gain: 1,
    colors: ['#f2f8fd', '#b9d3ea'],
    light: pale([0.98, 1, 1.04])
  },
  'color-sand': {
    id: 'color-sand',
    kind: 'screen',
    blur: 0,
    gain: 1,
    colors: ['#faf5ee', '#dccbb4'],
    light: pale([1.03, 1, 0.96])
  },
  'color-midnight': {
    id: 'color-midnight',
    kind: 'screen',
    blur: 0,
    gain: 1,
    colors: ['#2a3a5c', '#0a0f1c'],
    light: dark(0x4a5f8c, 0x8fb4ff, [0.08, 0.1, 0.18])
  },
  'color-mint': {
    id: 'color-mint',
    kind: 'screen',
    blur: 0,
    gain: 1,
    colors: ['#f3faf6', '#bfe0d1'],
    light: pale([0.98, 1.02, 1.0])
  }
}

/** The look of any scene; 3D scans share one, dark or light */
export const lookFor = (id: SceneId, dark = false): SceneLook =>
  isSplatScene(id)
    ? { id, kind: 'splat', blur: 0, gain: 1, light: dark ? SPLAT_DARK_LIGHT : SPLAT_LIGHT }
    : SCENE_LOOKS[id]

/** Backgrounds the Adjust panel can move: 3D scans and the 360° photos */
export const canAdjustScene = (id: SceneId): boolean =>
  isSplatScene(id) || ['pano', 'window'].includes(SCENE_LOOKS[id].kind)

/** Files of a scene, served by main's scene: protocol */
export const sceneUrl = (id: SceneId, file: string): string =>
  isSplatScene(id)
    ? `scene://splats/${splatSlug(id)}/${encodeURIComponent(file)}`
    : `scene://${id}/${file}`
